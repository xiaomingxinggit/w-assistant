(() => {
    const get = id => document.getElementById(id);
    const launcher = get('liveLauncher');
    const start = get('startLive');
    const settings = get('liveSettings');
    const dialog = get('liveDialog');
    const form = get('liveForm');
    const field = name => form.elements.namedItem(name);
    const feedback = get('liveError');
    const labels = {
        idle: '待启动', opening: '正在启动', waiting: '等待脚本接入', finding: '查找直播间',
        loading: '加载大屏', metrics: '配置指标', products: '配置商品', ready: '已接入', error: '接入异常'
    };
    let view;
    let rooms = new Map();
    let pending = false;
    let connected = false;

    const browsers = [...launcher.querySelectorAll('[data-browser]')].map(node => {
        const browser = node.dataset.browser;
        const name = node.querySelector('strong').textContent;
        const status = document.createElement('span');
        status.className = 'browser-status';
        status.setAttribute('role', 'status');
        const target = document.createElement('span');
        target.className = 'browser-target';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'browser-start';
        button.addEventListener('click', () => post({ action: 'start', browser }));
        node.append(status, target, button);
        return { browser, node, name, status, target, button };
    });

    function updateTargets() {
        if (!view) return;
        for (const { browser, target } of browsers) {
            const session = view.sessions[browser];
            const roomId = session.changed ? view.config.rooms[browser] : session.roomId || view.config.rooms[browser];
            const shop = rooms.get(roomId);
            const text = session.message && !session.changed ? session.message :
                shop || (roomId ? '房间 ' + roomId : '当前登录店铺');
            if (target.textContent !== text) target.textContent = text;
            target.title = shop && roomId ? shop + '  ' + roomId : text;
        }
    }

    function render() {
        if (!view) return;
        launcher.hidden = false;
        get('liveAutoLabel').hidden = !view.config.autoStart;
        let available = 0;
        let ready = 0;
        for (const { browser, node, name, status, button } of browsers) {
            const session = view.sessions[browser];
            const state = session.changed ? 'idle' : session.state;
            const canStart = state === 'idle' || state === 'error';
            if (canStart) available++;
            if (state === 'ready') ready++;
            node.dataset.state = connected ? state : 'error';
            status.textContent = connected ? labels[state] : '连接中断';
            button.textContent = state === 'error' ? '重试' : '启动';
            button.setAttribute('aria-label', button.textContent + ' ' + name);
            button.hidden = !canStart;
            button.disabled = pending || !connected;
        }
        start.disabled = pending || !connected || !available;
        start.querySelector('span').textContent = available === browsers.length ? '一键启动' :
            available ? '启动剩余大屏' : ready === browsers.length ? '全部已启动' : '正在接入';
        settings.disabled = pending || !connected;
        form.querySelector('button[type="submit"]').disabled = pending || !connected;
        updateTargets();
    }

    async function post(body) {
        if (!connected || pending) return;
        const error = body.action === 'save' ? get('liveFormError') : feedback;
        error.textContent = '';
        pending = true;
        render();
        try {
            const response = await fetch('/api/control/live-monitor', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body), signal: AbortSignal.timeout(15000)
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || '操作失败');
            view = result;
            feedback.textContent = result.warning;
            if (body.action === 'save') dialog.close();
        } catch (failure) {
            error.textContent = failure instanceof TypeError || failure.name === 'TimeoutError'
                ? '无法确认操作结果，请检查总控连接' : failure.message;
        } finally {
            pending = false;
            render();
        }
    }

    start.addEventListener('click', () => post({ action: 'start' }));
    settings.addEventListener('click', () => {
        for (const { browser } of browsers) field(browser).value = view.config.rooms[browser];
        field('autoStart').checked = view.config.autoStart;
        field('products').checked = view.config.products;
        get('liveFormError').textContent = '';
        dialog.showModal();
    });
    get('closeLiveDialog').addEventListener('click', () => dialog.close());
    form.addEventListener('submit', event => {
        event.preventDefault();
        const rooms = Object.fromEntries(browsers.map(({ browser }) => [browser, field(browser).value.trim()]));
        post({ action: 'save', config: {
            rooms, autoStart: field('autoStart').checked, products: field('products').checked
        } });
    });
    window.addEventListener('live:monitor', event => {
        view = event.detail;
        connected = true;
        feedback.textContent = view.warning;
        render();
    });
    window.addEventListener('live:rooms', event => {
        rooms = new Map(event.detail.map(room => [String(room.roomId), String(room.shopName || '').replace(/\u00b7/g, ' ')]));
        updateTargets();
    });
    window.addEventListener('live:disconnected', () => {
        connected = false;
        render();
    });
})();
