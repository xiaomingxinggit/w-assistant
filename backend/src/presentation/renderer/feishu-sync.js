(() => {
    const get = id => document.getElementById(id);
    const tab = get('feishuTab');
    if (tab.dataset.enabled !== 'true') return;
    tab.hidden = false;
    const panel = get('feishuPanel');
    const start = get('feishuStart');
    const stop = get('feishuStop');
    const retry = get('feishuRetry');
    const link = get('feishuOpen');
    const configure = get('feishuConfigure');
    const status = get('feishuSyncStatus');
    const badge = get('feishuBadge');
    const date = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    });
    const labels = { completed: '已同步', running: '同步中', stopping: '正在停止', stopped: '已停止', failed: '同步失败' };
    let current, timer, loadScript, sequence = 0, posting = false;

    function message(text) {
        text = String(text || '').replaceAll('\u00b7', ' ');
        if (status.textContent !== text) status.textContent = text;
        status.hidden = !text;
    }

    function render(data) {
        current = data;
        const { last, state, url, canDownload } = data;
        const active = state === 'running' || state === 'stopping';
        panel.dataset.state = state;
        badge.textContent = !url ? '未绑定' : labels[state] || (last ? '已同步' : '待同步');
        link.hidden = !url;
        if (url) link.href = url;
        else link.removeAttribute('href');
        window.setFeishuFolderLink(get('feishuFolder'), url && data.folderUrl);
        configure.hidden = Boolean(url);
        get('feishuSyncedAt').textContent = last ? date.format(new Date(last.syncedAt)) : '';
        void window.previewFeishuRoster(last, loadScript);
        start.hidden = active;
        start.disabled = posting || !url || !canDownload;
        stop.hidden = !active;
        stop.disabled = posting || state === 'stopping';
        retry.hidden = active || !url || !data.canRetry;
        retry.disabled = posting;
        if (!url) message('请在飞书设置中扫码连接或手动配置。');
        else if (!canDownload) message('从钉钉下载排班需要 Windows 本机总控。');
        else message(active || state === 'failed' ? data.message : '');
    }

    async function refresh(action = '') {
        if (posting || (!action && (panel.hidden || get('feishuRosterSection').hidden || document.hidden))) return;
        clearTimeout(timer);
        const request = ++sequence;
        posting = Boolean(action);
        if (posting) start.disabled = retry.disabled = stop.disabled = true;
        try {
            const response = await fetch('/api/feishu/sync' + (action ? '/' + action : ''), {
                method: action ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(10000),
                headers: action ? { 'Content-Type': 'application/json' } : {},
                body: action ? JSON.stringify(action === 'stop' ? { id: current.id } : {}) : undefined
            });
            const data = await response.json();
            if (request !== sequence) return;
            posting = false;
            if (response.ok) render(data);
            else {
                if (current) render(current);
                message(data.error || '无法读取飞书同步状态。');
            }
        } catch {
            if (request !== sequence) return;
            posting = false;
            if (current) render(current);
            badge.textContent = '连接中断';
            message('无法连接本机总控，请稍后重试。');
        } finally {
            if (request === sequence && !panel.hidden && !document.hidden) {
                timer = setTimeout(refresh, ['running', 'stopping'].includes(current?.state) ? 650 : 5000);
            }
        }
    }

    start.addEventListener('click', () => refresh('start'));
    retry.addEventListener('click', () => refresh('retry'));
    stop.addEventListener('click', () => refresh('stop'));
    configure.addEventListener('click', () => get('openSettings').click());
    get('settingsDialog').addEventListener('close', () => refresh());
    window.addEventListener('feishu:show', event => {
        loadScript = event.detail.loadScript;
        queueMicrotask(() => refresh());
    });
    get('feishuRosterMode').addEventListener('click', () => queueMicrotask(() => refresh()));
    document.addEventListener('visibilitychange', () => refresh());
})();
