(() => {
    const get = id => document.getElementById(id);
    const tab = get('industryTab');
    if (tab.dataset.industry !== 'true') return;
    tab.hidden = false;

    const panel = get('industryPanel');
    const board = get('industryBoard');
    const period = get('industryPeriod');
    const start = get('industryStart');
    const stop = get('industryStop');
    const status = get('industryStatus');
    const history = get('industryHistory');
    const preview = get('industryPreview');
    const empty = get('industryEmpty');
    const exports = get('industryExports');
    const endpoint = '/api/industry/collection';
    const showVerification = window.bindVerification('行业榜单', '罗盘', () => updateTask('stop'));
    const archives = '/api/industry/reports';
    const kinds = { product: get('industryProduct'), merchant: get('industryMerchant') };
    const productBoards = board.getAttribute('data-boards').split(',');
    const defaultBoard = '总榜';
    const legacyBoard = '商品卡榜';
    const realtimeBoard = '实时爆品挖掘榜';
    const periods = { merchant: '近7天' };
    for (const name of productBoards) periods[name] = [defaultBoard, legacyBoard, realtimeBoard].includes(name) ? '实时' : '近7天';
    const days = { 实时: 0, 近1天: 1, 近7天: 7, 近30天: 30 };
    const choices = key => key === realtimeBoard ? ['实时'] : Object.keys(days).filter(name => key !== 'merchant' || days[name]);
    const preferenceKey = 'industry.selection';
    const labels = { idle: '', running: '采集中', stopping: '正在停止', stopped: '已停止', completed: '已完成', failed: '采集失败' };
    const selected = {};
    let kind = 'product';
    let userSelected = false;
    let task;
    let posting = false;
    let notice = '';
    let disconnected = false;
    let timer;
    let taskRequest = 0;
    let listRequest = 0;
    let previewRequest = 0;
    let reports;

    const clean = value => String(value ?? '').replaceAll('\u00b7', ' ');
    const beijing = ms => new Date(ms + 8 * 3600000).toISOString();
    const range = ({ from, to }) => from === to ? from : from + ' 至 ' + to;
    const active = () => task?.state === 'running' || task?.state === 'stopping';
    const boardKey = item => item.kind === 'product' ? item.board ?? legacyBoard : item.kind;
    const currentKey = () => kind === 'product' ? board.value : kind;
    const boardName = key => key === 'merchant' ? kinds.merchant.textContent : key;

    function restoreSelection() {
        try {
            const saved = JSON.parse(window.sessionStorage.getItem(preferenceKey));
            if (!saved || !Object.hasOwn(kinds, saved.kind)) return;
            kind = saved.kind;
            if (productBoards.includes(saved.board)) board.value = saved.board;
            for (const key of Object.keys(periods)) {
                const value = saved.periods?.[key] ?? (key === legacyBoard ? saved.periods?.product : null);
                if (choices(key).includes(value)) periods[key] = value;
            }
        } catch {}
    }

    function rememberSelection() {
        try {
            window.sessionStorage.setItem(preferenceKey, JSON.stringify({ kind, board: board.value, periods }));
        } catch {}
    }

    function node(tag, text) {
        const element = document.createElement(tag);
        element.textContent = clean(text);
        return element;
    }

    function option(value, label) {
        const item = node('option', label);
        item.value = value;
        return item;
    }

    async function request(url, body) {
        const options = { cache: 'no-store', signal: AbortSignal.timeout(12000) };
        if (body) {
            options.method = 'POST';
            options.headers = { 'Content-Type': 'application/json' };
            options.body = JSON.stringify(body);
        }
        const response = await fetch(url, options);
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(clean(result?.error) || '读取失败，请重试');
        return result;
    }

    function renderTask() {
        showVerification(task, posting, notice);
        const key = currentKey();
        const count = days[periods[key]];
        const now = Date.now();
        const date = offset => beijing(now - offset * 86400000).slice(0, 10);
        const job = task?.job;
        const same = job?.kind === kind && boardKey(job) === key && job.period === periods[key];
        const published = same && task.state === 'completed' && (job.requestedTo || job.to) === date(count ? 1 : 0);
        const confirmed = published || (same && active() && job.requestedTo);
        const interval = (same && active()) || published ? job : { from: date(count), to: date(count ? 1 : 0) };
        get('industryRange').textContent = (count && !confirmed ? '预计 ' : '') + range(interval);
        start.hidden = active();
        start.disabled = !task || disconnected || posting || active();
        const waiting = task?.state === 'running' && task.waitingForVerification;
        stop.hidden = !active() || Boolean(waiting);
        stop.disabled = posting || task?.state !== 'running';
        const progress = active() && !same ? boardName(boardKey(job)) + ' ' + job.period + ' ' : '';
        const message = notice || (active() || same ? progress + (waiting ? '等待验证' : task.message || labels[task.state]) : '');
        status.dataset.state = notice ? 'failed' : task?.state || 'idle';
        if (status.textContent !== clean(message)) status.textContent = clean(message);
    }

    function selectBoard(next) {
        if (!disconnected) notice = '';
        kind = next;
        for (const [key, button] of Object.entries(kinds)) button.setAttribute('aria-pressed', String(key === kind));
        get('industryBoardField').hidden = kind !== 'product';
        get('industryCarrier').hidden = kind !== 'merchant';
        const key = currentKey();
        period.replaceChildren(...choices(key).map(name => option(name, name)));
        period.value = periods[key];
        period.disabled = key === realtimeBoard;
        renderTask();
        if (reports) renderHistory();
    }

    async function updateTask(action) {
        if (posting || (action === 'start' && panel.hidden)) return;
        clearTimeout(timer);
        const index = ++taskRequest;
        posting = Boolean(action);
        if (action) {
            notice = '';
            renderTask();
        }
        try {
            const body = action === 'start' ? { kind, period: periods[currentKey()] } : action === 'stop' ? { id: task.id } : null;
            if (action === 'start' && kind === 'product') body.board = board.value;
            const next = await request(action ? endpoint + '/' + action : endpoint, body);
            if (index !== taskRequest) return;
            if (!Object.hasOwn(labels, next.state)) throw new Error('任务状态无效');
            const previous = task;
            task = next;
            if (disconnected || previous?.id !== task.id || previous?.state !== task.state) notice = '';
            disconnected = false;
            if (!previous && !userSelected && active()) {
                const key = boardKey(task.job);
                if (task.job.kind === 'product') board.value = key;
                periods[key] = task.job.period;
                selectBoard(task.job.kind);
                rememberSelection();
            }
            if (previous && task.reportId && previous.reportId !== task.reportId) {
                selected[boardKey(task.job)] = task.reportId;
                if (!panel.hidden) void loadReports();
            }
        } catch (error) {
            if (index !== taskRequest) return;
            disconnected = !action || error.name !== 'Error';
            notice = error.name === 'Error' ? error.message : '连接失败，正在重试';
        } finally {
            if (index === taskRequest) {
                posting = false;
                renderTask();
                if (action && notice) void updateTask();
                else timer = setTimeout(() => updateTask(), active() || disconnected ? 1200 : panel.hidden ? 15000 : 8000);
            }
        }
    }

    function clearPreview(message) {
        previewRequest++;
        preview.hidden = exports.hidden = true;
        get('industrySummary').textContent = '';
        empty.hidden = false;
        empty.textContent = clean(message);
    }

    function cells(tag, columns, values) {
        return values.map((value, index) => {
            const cell = node(tag, value || '—');
            const column = columns[index];
            if (/名称|商品信息|店铺信息|TOP成交商品/.test(column)) cell.className = 'industry-name';
            else if (/ID$/.test(column)) cell.className = 'industry-id';
            return cell;
        });
    }

    function sortByPayment(rows, index) {
        const units = { '': 1, 万: 1e4, 亿: 1e8 };
        const ranked = rows.map(row => {
            const text = clean(row.values[index]).replace(/[，,\s]/g, '');
            const amounts = text.matchAll(/(\d+(?:\.\d+)?)([万亿]?)/g);
            const [lower = -1, upper = lower] = Array.from(amounts, ([, value, unit]) => Number(value) * units[unit]);
            return { row, lower, upper };
        });
        ranked.sort((a, b) => b.lower - a.lower || b.upper - a.upper);
        return ranked.map(item => item.row);
    }

    function renderRanking({ columns, rows }) {
        const payment = columns.findIndex((name, index) =>
            /支付金额(?:[（(]元[)）])?$/.test(name.replace(/\s/g, '')) && rows.some(row => /\d/.test(row.values[index])));
        const byPayment = payment >= 0;
        const headers = cells('th', columns, columns);
        if (byPayment) {
            headers[payment].setAttribute('aria-sort', 'descending');
            const change = columns.indexOf('排名变化');
            if (change >= 0) headers[change].textContent = '罗盘排名变化';
        }
        get('industryHead').replaceChildren(node('th', byPayment ? '金额排名' : '排名'), ...headers);
        const ordered = byPayment ? sortByPayment(rows, payment) : rows;
        get('industryRows').replaceChildren(...ordered.map(({ label, values }, position) => {
            const row = document.createElement('tr');
            const rank = node('th', byPayment ? position + 1 : label);
            const fields = cells('td', columns, values);
            if (byPayment) {
                rank.title = '罗盘排名 ' + label;
                fields[payment].className = 'industry-payment';
            }
            row.append(rank, ...fields);
            return row;
        }));
    }

    async function loadPreview() {
        const id = history.value;
        const url = archives + '/' + encodeURIComponent(id);
        clearPreview('正在读取榜单…');
        const index = previewRequest;
        try {
            const report = await request(url);
            if (index !== previewRequest) return;
            if (boardKey(report) !== currentKey() || report.id !== id) throw new Error('榜单不匹配，请刷新采集记录');
            renderRanking(report);
            get('industrySummary').textContent = clean([report.shop, range(report), report.rowCount + ' 条'].join('  '));
            get('industryCsv').href = url + '/csv';
            get('industryJson').href = url + '/json';
            preview.scrollTop = preview.scrollLeft = 0;
            empty.hidden = true;
            preview.hidden = exports.hidden = false;
        } catch (error) {
            if (index === previewRequest) clearPreview(error.name === 'Error' ? error.message : '榜单读取失败，请刷新采集记录');
        }
    }

    function renderHistory() {
        const key = currentKey();
        const entries = reports.filter(report => boardKey(report) === key);
        history.hidden = !entries.length;
        history.replaceChildren(...entries.map(report => {
            const time = beijing(Date.parse(report.fetchedAt)).slice(0, 19).replace('T', ' ');
            const carrier = report.kind === 'merchant' ? '  ' + (report.carrier ?? '商品卡') : '';
            return option(report.id, time + '  ' + report.period + carrier);
        }));
        if (!entries.length) return clearPreview('暂无' + boardName(key) + '记录');
        history.value = entries.find(report => report.id === selected[key])?.id || entries[0].id;
        void loadPreview();
    }

    async function loadReports() {
        const index = ++listRequest;
        try {
            const data = await request(archives);
            if (index !== listRequest) return;
            reports = data.reports;
            renderHistory();
        } catch (error) {
            if (index !== listRequest) return;
            reports = null;
            history.hidden = true;
            clearPreview(error.name === 'Error' ? error.message : '采集记录读取失败，请重试');
        }
    }

    for (const [key, button] of Object.entries(kinds)) {
        button.addEventListener('click', () => {
            userSelected = true;
            if (key !== kind) selectBoard(key);
            rememberSelection();
        });
    }
    board.addEventListener('change', () => {
        userSelected = true;
        selectBoard(kind);
        rememberSelection();
    });
    period.addEventListener('change', () => {
        userSelected = true;
        if (!disconnected) notice = '';
        periods[currentKey()] = period.value;
        rememberSelection();
        renderTask();
    });
    start.addEventListener('click', () => void updateTask('start'));
    stop.addEventListener('click', () => void updateTask('stop'));
    history.addEventListener('change', () => {
        selected[currentKey()] = history.value;
        void loadPreview();
    });
    get('industryReload').addEventListener('click', loadReports);
    window.addEventListener('industry:show', () => {
        void updateTask();
        void loadReports();
    });
    board.replaceChildren(...productBoards.map(name => option(name, name)));
    board.value = defaultBoard;
    restoreSelection();
    selectBoard(kind);
    timer = setTimeout(() => updateTask(), 1200);
})();
