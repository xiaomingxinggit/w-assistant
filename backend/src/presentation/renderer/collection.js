(() => {
    if (window.electronAPI) return;

    const get = id => document.getElementById(id);
    const endpoint = '/api/qianchuan/collection';
    const showVerification = window.bindVerification('千川', '抖店或千川', () => action('stop'));
    const dialog = get('collectionDialog');
    const products = get('collectionProducts');
    const performance = get('collectionPerformance');
    const archive = get('collectionDate');
    const start = get('collectionStartDate');
    const end = get('collectionEndDate');
    const audience = get('collectionAudience');
    const concurrency = get('collectionConcurrency');
    const month = get('collectionMonth');
    const liveStart = get('collectionLiveStart');
    const liveEnd = get('collectionLiveEnd');
    const exportShop = get('collectionExportShop');
    const exportJson = get('exportCollectionJson');
    const exportCsv = get('exportCollectionCsv');
    const submit = get('collectionStart');
    const stop = get('collectionStop');
    const resume = get('collectionResume');
    const status = get('collectionStatus');
    const progress = get('collectionProgress');
    const shops = ['chikoku鞋类旗舰店', 'chikoku女鞋旗舰店', 'chikoku官方旗舰店'];
    const labels = {
        idle: '', running: '采集中', stopping: '正在停止', stopped: '已停止', paused: '已暂停', completed: '已完成'
    };
    const clean = value => String(value || '').replace(/\u00b7/g, ' ');
    const day = 86400000;
    const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    let type = 'products';
    let task;
    let timer;
    let reading;
    let posting = false;
    let downloading = false;
    let connectionError = '';
    let notice = '';

    function recent() {
        if (!archive.value) return;
        start.value = new Date(Date.parse(archive.value) - 2 * day).toISOString().slice(0, 10);
        end.value = start.max = end.max = archive.value;
    }

    function selectMonth() {
        if (!month.value) return;
        liveStart.value = month.value + '-01';
        const next = new Date(liveStart.value);
        next.setUTCMonth(next.getUTCMonth() + 1);
        const boundary = next.toISOString().slice(0, 10);
        liveEnd.value = boundary < today() ? boundary : today();
    }

    function defaults() {
        archive.max = archive.value = liveStart.max = liveEnd.max = today();
        audience.value = 'groups';
        concurrency.value = '10';
        recent();
        month.max = month.value = archive.value.slice(0, 7);
        selectMonth();
    }

    function showJob(job) {
        type = job.type;
        if (type === 'products') {
            archive.value = start.max = end.max = job.date;
            start.value = job.startDate;
            end.value = job.endDate;
            concurrency.value = String(job.concurrency);
            audience.value = job.audienceScope;
        } else {
            month.value = '';
            liveStart.value = job.startDate;
            liveEnd.value = job.endDate;
        }
    }

    function jobValues() {
        const live = type === 'performance';
        const startDate = live ? liveStart.value : start.value;
        const endDate = live ? liveEnd.value : end.value;
        if (!startDate || !endDate || startDate > endDate) throw new Error('请选择有效的起止日期。');
        if (live) {
            if (endDate > today() || Date.parse(endDate) - Date.parse(startDate) >= 32 * day) {
                throw new Error('请选择截至今天的 1 至 32 天。');
            }
            return { type, startDate, endDate };
        }
        const date = archive.value;
        if (!date || date > today() || endDate > date) throw new Error('结束日期不能晚于归档日，归档日不能晚于今天。');
        const count = Number(concurrency.value);
        if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error('并发数须为 1 至 10 的整数。');
        return { type, date, startDate, endDate, concurrency: count, audienceScope: audience.value };
    }

    function active() {
        return ['running', 'paused', 'stopping'].includes(task?.state);
    }

    function render() {
        const locked = active() || posting;
        const live = type === 'performance';
        const unavailable = !task || Boolean(connectionError);
        products.setAttribute('aria-pressed', String(!live));
        performance.setAttribute('aria-pressed', String(live));
        products.disabled = performance.disabled = locked;
        get('collectionProductFields').hidden = exportJson.hidden = live;
        get('collectionLiveFields').hidden = get('collectionExportField').hidden = exportCsv.hidden = !live;
        get('collectionProductFields').disabled = locked || live;
        get('collectionLiveFields').disabled = locked || !live;
        exportCsv.disabled = exportJson.disabled = downloading;
        submit.hidden = active();
        stop.hidden = !active();
        resume.hidden = task?.state !== 'paused';
        stop.disabled = posting || task?.state === 'stopping';
        resume.disabled = posting || unavailable;
        submit.disabled = locked || unavailable;
        status.textContent = clean(connectionError || notice) || (!task ? '正在读取任务…' : '');
        status.dataset.state = connectionError || notice ? 'error' : '';

        const state = task?.state;
        const waiting = state === 'running' && task.waitingForVerification;
        showVerification(task, posting, connectionError || notice);
        const stateLabel = waiting ? '等待验证' : labels[state];
        const taskLabel = active() ? '千川' + stateLabel : '';
        get('openProductCollection').textContent = taskLabel || '千川采集';
        get('openPerformanceCollection').textContent = taskLabel || '自动采集';
        progress.hidden = !task?.job || task.job.type !== type || state === 'idle';
        if (progress.hidden) return;
        progress.dataset.state = waiting ? 'waiting' : state;
        const index = Math.min(task.shopIndex + 1, task.total);
        const shop = task.shop ? '第 ' + index + ' / ' + task.total + ' 家  ' + clean(task.shop) : live ? '直播业绩' : '商品统计';
        get('collectionShop').textContent = shop;
        get('collectionState').textContent = stateLabel;
        get('collectionMessage').textContent = clean(task.message);
        get('collectionWarnings').textContent = (task.warnings || []).slice(-2).map(clean).join(' ');
    }

    function accept(next) {
        if (!Object.hasOwn(labels, next?.state)) throw new Error('无法读取任务状态。');
        const previous = task;
        task = next;
        connectionError = '';
        if (previous && (task.id !== previous.id || task.state !== previous.state)) notice = '';
        if (active()) showJob(task.job);
        if (!previous || !task.job) return;
        const updated = previous.revision !== task.revision;
        const completed = task.state === 'completed' && (previous.state !== 'completed' || previous.id !== task.id);
        if (updated || completed) window.dispatchEvent(new CustomEvent('qianchuan:archive', { detail: task.job }));
    }

    async function request(url, options) {
        const response = await fetch(url, { cache: 'no-store', ...options });
        if (response.status === 404) throw new Error('本机服务未启用千川采集。');
        const data = await response.json().catch(() => null);
        if (!response.ok || !data) throw new Error(clean(data?.error) || '请求失败，请稍后重试。');
        return data;
    }

    function cancelPoll() {
        clearTimeout(timer);
        reading?.abort();
        reading = null;
    }

    function schedule() {
        render();
        timer = setTimeout(refresh, active() ? 1200 : dialog.open ? 3000 : 15000);
    }

    async function refresh() {
        if (posting) return;
        cancelPoll();
        const controller = new AbortController();
        reading = controller;
        try {
            const next = await request(endpoint, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
            if (!controller.signal.aborted) accept(next);
        } catch (error) {
            if (controller.signal.aborted) return;
            connectionError = error.name === 'Error' ? error.message : '无法读取任务，正在重试。';
        } finally {
            if (reading === controller) {
                reading = null;
                schedule();
            }
        }
    }

    async function action(name) {
        if (posting || (!dialog.open && !(name === 'stop' && task?.waitingForVerification))) return;
        cancelPoll();
        posting = true;
        notice = '';
        let awaitingResult = false;
        try {
            const payload = name === 'start' ? jobValues() : { id: task.id };
            render();
            awaitingResult = true;
            accept(await request(endpoint + '/' + name, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload), signal: AbortSignal.timeout(15000)
            }));
            awaitingResult = false;
        } catch (error) {
            notice = error.name === 'Error' ? error.message : '操作结果待确认，请查看任务状态。';
        } finally {
            posting = false;
            if (awaitingResult) void refresh();
            else schedule();
        }
    }

    function download(name, content, mime) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([content], { type: mime }));
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    async function downloadProducts() {
        const date = archive.value;
        if (!date) throw new Error('请选择归档日期。');
        const { snapshots } = await request('/api/qianchuan/snapshots?' + new URLSearchParams({ date }));
        if (!snapshots.length) throw new Error('该日期暂无商品归档。');
        const data = shops.map(shop => {
            const find = kind => snapshots.find(row => row.shop === shop && row.kind === kind)?.data ?? null;
            return { shop, materials: find('materials'), ranking: find('products'), associations: find('associations') };
        });
        download('w-小助手-千川商品统计-' + date + '.json', JSON.stringify(data, null, 2), 'application/json');
    }

    async function downloadLive() {
        const { startDate, endDate } = jobValues();
        const shop = exportShop.value;
        const query = new URLSearchParams({ shop, startDate, endDate });
        const { snapshots } = await request('/api/qianchuan/live-performance?' + query);
        const latest = snapshots.sort((a, b) => b.collectedAt.localeCompare(a.collectedAt))[0];
        if (!latest) throw new Error('该店铺在所选区间暂无小时明细。');
        const lines = ['日期,时段,消耗,GMV,1小时内退款率'];
        for (const { date, time, cost, gmv, refundRate1h } of latest.data.rows) {
            const refund = Number((refundRate1h * 100).toFixed(4)) + '%';
            lines.push([date, time, cost, gmv, refund].join(','));
        }
        download(shop + '_' + startDate + '_至_' + endDate + '.csv', '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    }

    async function exportArchive() {
        if (downloading) return;
        downloading = true;
        notice = '';
        render();
        try {
            if (type === 'products') await downloadProducts();
            else await downloadLive();
        } catch (error) {
            notice = error.name === 'Error' ? error.message : '导出失败，请重试。';
        } finally {
            downloading = false;
            render();
        }
    }

    for (const shop of shops) {
        const option = document.createElement('option');
        option.value = option.textContent = shop;
        exportShop.append(option);
    }
    for (const [name, trigger, tab] of [
        ['products', get('openProductCollection'), products],
        ['performance', get('openPerformanceCollection'), performance]
    ]) {
        trigger.hidden = false;
        trigger.addEventListener('click', () => {
            type = name;
            notice = '';
            defaults();
            if (active()) showJob(task.job);
            render();
            dialog.showModal();
            void refresh();
        });
        tab.addEventListener('click', () => {
            type = name;
            notice = '';
            render();
        });
    }
    archive.addEventListener('change', recent);
    get('collectionRecent').addEventListener('click', recent);
    month.addEventListener('change', selectMonth);
    for (const input of [liveStart, liveEnd]) input.addEventListener('change', () => { month.value = ''; });
    get('collectionForm').addEventListener('input', () => { notice = ''; render(); });
    get('collectionForm').addEventListener('submit', event => {
        event.preventDefault();
        if (!submit.disabled) void action('start');
    });
    stop.addEventListener('click', () => void action('stop'));
    resume.addEventListener('click', () => void action('resume'));
    exportJson.addEventListener('click', exportArchive);
    exportCsv.addEventListener('click', exportArchive);
    get('closeCollection').addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape') event.stopPropagation();
    });
    void refresh();
})();
