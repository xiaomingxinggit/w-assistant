(() => {
    const get = id => document.getElementById(id);
    const endpoint = '/api/qianchuan/collection';
    const showVerification = window.bindVerification('千川', '抖店或千川', () => action('stop'));
    const entries = [
        { type: 'products', trigger: get('openProductCollection'), options: get('productCollectionOptions'), panel: get('productCollectionPanel') },
        { type: 'performance', trigger: get('openPerformanceCollection'), options: get('performanceCollectionOptions'), panel: get('performanceCollectionPanel') }
    ];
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
    let task;
    let timer;
    let reading;
    let posting = false;
    let downloading = false;
    let connectionError = '';
    let notice = '';
    let manualRoster = '';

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

    function defaults(type) {
        const date = today();
        if (type === 'products') {
            archive.max = archive.value = date;
            audience.value = 'groups';
            concurrency.value = '10';
            recent();
        } else {
            liveStart.max = liveEnd.max = date;
            month.max = month.value = date.slice(0, 7);
            selectMonth();
        }
    }

    function showJob(job) {
        if (job.type === 'products') {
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

    function jobValues(type) {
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
        const unavailable = !task || Boolean(connectionError);
        get('collectionProductFields').disabled = get('collectionLiveFields').disabled = locked;
        exportCsv.disabled = exportJson.disabled = downloading;
        stop.hidden = !active();
        resume.hidden = task?.state !== 'paused';
        stop.disabled = posting || task?.state === 'stopping';
        resume.disabled = posting || unavailable || manualRoster === 'reading' || manualRoster === 'invalid';
        status.textContent = clean(connectionError || notice);
        status.dataset.state = connectionError || notice ? 'error' : '';

        const state = task?.state;
        const waiting = state === 'running' && task.waitingForVerification;
        showVerification(task, posting, connectionError || notice);
        const syncing = task?.roster === 'pending';
        const stateLabel = syncing && state === 'running' ? '同步排班中' : waiting ? '等待验证' : labels[state];
        for (const { type, trigger } of entries) {
            trigger.disabled = locked || unavailable;
            trigger.textContent = active() && task.job.type === type ? stateLabel : '自动采集';
        }
        progress.hidden = !task?.job || state === 'idle' || (!active() && Boolean(status.textContent));
        get('collectionFeedback').hidden = progress.hidden && !status.textContent;
        if (progress.hidden) return;
        progress.dataset.state = waiting ? 'waiting' : state;
        const index = Math.min(task.shopIndex + 1, task.total);
        const name = task.job.type === 'performance' ? '直播业绩' : '商品统计';
        get('collectionShop').textContent = task.shop ? name + '  第 ' + index + ' / ' + task.total + ' 家  ' + clean(task.shop) : name;
        get('collectionState').textContent = stateLabel;
        let message = task.message;
        if (syncing && state === 'paused') {
            message = {
                reading: '正在读取排班表',
                invalid: '请重新上传排班表，或清空选择后重试钉钉。',
                ready: '已选择排班表，点击继续采集千川。'
            }[manualRoster] || message + ' 可上传排班表后继续，或直接继续重试钉钉。';
        }
        get('collectionMessage').textContent = clean(message);
        get('collectionWarnings').textContent = (task.warnings || []).slice(-2).map(clean).join(' ');
    }

    function notifyRoster() {
        if (task) window.dispatchEvent(new CustomEvent('qianchuan:roster', { detail: task }));
    }

    function accept(next) {
        if (!Object.hasOwn(labels, next?.state)) throw new Error('无法读取任务状态。');
        const previous = task;
        task = next;
        connectionError = '';
        if (task.id !== previous?.id || task.state !== 'paused' || task.roster !== 'pending') manualRoster = '';
        if (!previous || task.id !== previous.id || task.roster !== previous.roster ||
            task.rosterVersion !== previous.rosterVersion || task.state !== previous.state) notifyRoster();
        if (previous && (task.id !== previous.id || task.state !== previous.state)) notice = '';
        if (active()) showJob(task.job);
        if (!previous || !task.job) return;
        const updated = previous.revision !== task.revision;
        const completed = task.state === 'completed' && (previous.state !== 'completed' || previous.id !== task.id);
        if (updated || completed) window.dispatchEvent(new CustomEvent('qianchuan:archive', { detail: task.job }));
    }

    async function request(url, options) {
        const response = await fetch(url, { cache: 'no-store', ...options });
        if (response.status === 404) throw new Error('本机服务未启用自动采集。');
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
        timer = setTimeout(refresh, active() ? 1200 : connectionError ? 3000 : 15000);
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

    async function action(name, type) {
        if (posting || !task) return;
        if (name === 'start' && (active() || connectionError)) return;
        if (name === 'stop' && !['running', 'paused'].includes(task.state)) return;
        if (name === 'resume' && (task.state !== 'paused' || resume.disabled)) return;
        cancelPoll();
        posting = true;
        notice = '';
        let awaitingResult = false;
        try {
            const payload = name === 'start' ? jobValues(type) : { id: task.id };
            if (name === 'resume' && manualRoster === 'ready') payload.manualRoster = true;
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
        const { startDate, endDate } = jobValues('performance');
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

    async function exportArchive(downloadArchive) {
        if (downloading) return;
        downloading = true;
        notice = '';
        render();
        try {
            await downloadArchive();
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
    for (const { type, trigger, options, panel } of entries) {
        defaults(type);
        trigger.addEventListener('click', () => {
            if (trigger.disabled) return;
            if (panel.hidden) defaults(type);
            void action('start', type);
        });
        options.addEventListener('click', () => {
            panel.hidden = !panel.hidden;
            options.setAttribute('aria-expanded', String(!panel.hidden));
            if (!panel.hidden && !active()) defaults(type);
            notice = '';
            render();
        });
        panel.addEventListener('input', () => { notice = ''; render(); });
    }
    window.addEventListener('performance:show', notifyRoster);
    window.addEventListener('performance:manual-roster', ({ detail }) => {
        if (task?.roster !== 'pending' || task.state !== 'paused' || detail.id !== task.id) return;
        manualRoster = detail.state;
        render();
    });
    archive.addEventListener('change', recent);
    get('collectionRecent').addEventListener('click', recent);
    month.addEventListener('change', selectMonth);
    for (const input of [liveStart, liveEnd]) input.addEventListener('change', () => { month.value = ''; });
    stop.addEventListener('click', () => void action('stop'));
    resume.addEventListener('click', () => void action('resume'));
    exportJson.addEventListener('click', () => void exportArchive(downloadProducts));
    exportCsv.addEventListener('click', () => void exportArchive(downloadLive));
    void refresh();
})();
