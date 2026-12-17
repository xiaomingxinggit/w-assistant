(() => {
    const get = id => document.getElementById(id);
    const launcher = get('liveLauncher');
    const start = get('startLive');
    const settings = get('liveSettings');
    const dialog = get('liveDialog');
    const form = get('liveForm');
    const field = name => form.elements.namedItem(name);
    const save = form.querySelector('button[type="submit"]');
    const formError = get('liveFormError');
    const manualRoom = 'room';
    const feedback = get('liveError');
    const initialize = get('initializeLive');
    const stop = get('stopLive');
    const clean = value => String(value || '').replace(/\u00b7/g, ' ');
    const labels = {
        idle: '待启动', opening: '正在启动', waiting: '等待开播', finding: '查找直播间',
        login: '等待登录', initialized: '已初始化', stopping: '关闭中',
        loading: '加载大屏', metrics: '配置指标', products: '配置商品', ready: '已接入', error: '接入异常'
    };
    let view;
    let rooms = new Map();
    let pending = false;
    let connected = false;
    let conflict = false;

    const browsers = [...launcher.querySelectorAll('[data-browser]')].map(node => {
        const browser = node.dataset.browser;
        const name = node.querySelector('strong').textContent;
        const status = document.createElement('span');
        status.className = 'browser-status';
        status.setAttribute('role', 'status');
        const target = document.createElement('button');
        target.type = 'button';
        target.className = 'browser-target';
        target.setAttribute('aria-haspopup', 'dialog');
        target.setAttribute('aria-controls', dialog.id);
        const select = field(browser + 'Shop');
        const room = field(browser);
        target.addEventListener('click', () => openSettings(select));
        const message = document.createElement('p');
        message.className = 'browser-message';
        const actions = document.createElement('div');
        actions.className = 'browser-actions';
        const streams = document.createElement('span');
        actions.append(streams);
        function addAction(action) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'browser-' + action;
            button.addEventListener('click', () => post({ action, browser }));
            actions.append(button);
            return button;
        }
        const login = addAction('initialize');
        const close = addAction('stop');
        const launch = addAction('start');
        node.append(status, target, message, actions);
        return { browser, node, name, status, target, message, streams, login, close, launch, select, room };
    });

    function updateTargets() {
        if (!view) return;
        for (const { browser, name, target } of browsers) {
            const session = view.sessions[browser];
            const roomId = session.changed ? view.config.rooms[browser] : session.roomId || view.config.rooms[browser];
            const shop = clean(view.config.shops?.[browser] || rooms.get(roomId));
            const text = shop || (roomId ? '房间 ' + roomId : '当前登录店铺');
            if (target.textContent !== text) target.textContent = text;
            target.title = [shop, roomId].filter(Boolean).join('  ') || text;
            target.setAttribute('aria-label', name + ' 指定店铺 ' + text);
        }
    }

    function render() {
        if (!view) return;
        launcher.hidden = false;
        get('liveAutoLabel').hidden = !view.config.autoStart;
        const busy = pending || !connected;
        let available = 0;
        let ready = 0;
        let canClose = false;
        let canInitializeAll = true;
        for (const { browser, node, name, status, message, streams, login, close, launch, target } of browsers) {
            const session = view.sessions[browser];
            const state = session.changed ? 'idle' : session.state;
            const canStart = ['idle', 'error', 'initialized', 'login'].includes(state);
            const canInitialize = canStart && (state !== 'login' || session.initializing);
            const open = !['idle', 'stopping'].includes(session.state);
            if (open) canClose = true;
            if (!canInitialize) canInitializeAll = false;
            if (canStart) available++;
            if (state === 'ready') ready++;
            node.dataset.state = connected ? state : 'error';
            status.textContent = connected ? labels[state] || '正在接入' : '连接中断';
            const detail = clean(session.message);
            message.textContent = connected && !session.changed && detail !== status.textContent ? detail : '';
            streams.hidden = !connected || state !== 'ready';
            streams.textContent = view.config.products ? '直播间和商品' : '仅直播间';
            target.disabled = busy;
            const setAction = (button, text, visible) => {
                button.textContent = text;
                button.setAttribute('aria-label', text + ' ' + name);
                button.hidden = !visible;
                button.disabled = busy || !visible;
            };
            const loginText = { idle: '初始化', login: '前往登录', initialized: '查看窗口', error: '重新登录' };
            setAction(login, loginText[state] || '初始化', canInitialize);
            setAction(close, '关闭', open);
            const launchText = state === 'login' && !session.initializing ? '前往登录' : state === 'error' ? '重试' : '启动';
            setAction(launch, launchText, canStart);
        }
        initialize.disabled = busy || !canInitializeAll;
        stop.disabled = busy || !canClose;
        start.disabled = busy || !available;
        start.querySelector('span').textContent = available === browsers.length ? '一键启动' :
            available ? '启动剩余店铺' : ready === browsers.length ? '全部已启动' : '正在接入';
        settings.disabled = busy;
        save.disabled = busy || conflict;
        updateTargets();
    }

    async function post(body) {
        if (!connected || pending) return;
        const error = body.action === 'save' ? formError : feedback;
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
            feedback.textContent = clean(result.warning);
            if (body.action === 'save') dialog.close();
        } catch (failure) {
            error.textContent = failure instanceof TypeError || failure.name === 'TimeoutError'
                ? '无法确认操作结果，请检查总控连接' : clean(failure.message);
        } finally {
            pending = false;
            render();
        }
    }

    function validateShops() {
        const chosen = browsers.map(({ select }) => select.value);
        conflict = false;
        for (const { select, room } of browsers) {
            room.hidden = room.disabled = select.value !== manualRoom;
            room.required = !room.disabled;
            const duplicate = select.value !== '' && select.value !== manualRoom &&
                chosen.indexOf(select.value) !== chosen.lastIndexOf(select.value);
            select.setAttribute('aria-invalid', String(duplicate));
            if (duplicate) conflict = true;
        }
        formError.textContent = conflict ? '同一家店只能指定一次' : '';
        save.disabled = pending || !connected || conflict;
    }

    function openSettings(focus) {
        for (const { browser, select, room } of browsers) {
            select.replaceChildren(new Option('当前登录店铺', ''));
            for (const shop of view.availableShops || []) select.add(new Option(clean(shop), shop));
            select.add(new Option('大屏链接或房间号', manualRoom));
            room.value = view.config.rooms[browser];
            select.value = room.value ? manualRoom : view.config.shops?.[browser] || '';
        }
        field('autoStart').checked = view.config.autoStart;
        field('products').checked = view.config.products;
        validateShops();
        dialog.showModal();
        focus?.focus();
    }

    initialize.addEventListener('click', () => post({ action: 'initialize' }));
    start.addEventListener('click', () => post({ action: 'start' }));
    stop.addEventListener('click', () => post({ action: 'stop' }));
    settings.addEventListener('click', () => openSettings());
    form.addEventListener('input', validateShops);
    get('closeLiveDialog').addEventListener('click', () => dialog.close());
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (conflict) return;
        const rooms = {}, shops = {};
        for (const { browser, select, room } of browsers) {
            const manual = select.value === manualRoom;
            if (manual && !room.value.trim()) {
                formError.textContent = '请填写大屏链接或房间号';
                room.focus();
                return;
            }
            rooms[browser] = manual ? room.value.trim() : '';
            shops[browser] = manual ? '' : select.value;
        }
        post({ action: 'save', config: {
            rooms, shops, autoStart: field('autoStart').checked, products: field('products').checked
        } });
    });
    window.addEventListener('live:monitor', event => {
        view = event.detail;
        connected = true;
        feedback.textContent = clean(view.warning);
        render();
    });
    window.addEventListener('live:rooms', event => {
        rooms = new Map(event.detail.map(room => [String(room.roomId), clean(room.shopName)]));
        updateTargets();
    });
    window.addEventListener('live:disconnected', () => {
        connected = false;
        render();
    });
})();
