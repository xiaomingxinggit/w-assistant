window.setFeishuFolderLink = function (link, url) {
    const valid = typeof url === 'string' &&
        /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*feishu\.cn\/drive\/folder\/[\w-]+\/?$/i.test(url);
    link.hidden = !valid;
    if (valid) link.href = url;
    else link.removeAttribute('href');
};

window.createFeishuConnect = function ({ byId, requestJson, requestError, updateControls, load, showManual, setStatus }) {
    const panel = byId('feishuConnect');
    const title = byId('feishuConnectTitle');
    const image = byId('feishuConnectQr');
    const expiry = byId('feishuConnectExpiry');
    const review = byId('feishuConnectReview');
    const message = byId('feishuConnectMessage');
    const link = byId('feishuConnectLink');
    const action = byId('feishuConnectAction');
    const cancel = byId('feishuConnectCancel');
    const disconnect = byId('feishuDisconnect');
    const manual = byId('feishuManual');
    const fields = byId('feishuSettingsFields');
    const visible = () => byId('settingsDialog').open && !byId('feishuSettingsForm').hidden;
    const clean = text => typeof text === 'string' ? text.replaceAll('\u00b7', ' ').trim() : '';
    const post = (body, signal) => requestJson('/api/feishu/sync/connect', 'POST', body,
        body.action === 'confirm' ? 180000 : 60000, signal);
    const cancelSession = id => id && post({ action: 'cancel', sessionId: id }).catch(() => {});
    const labels = {
        idle: ['飞书排班同步', '扫码连接飞书'],
        unavailable: ['无法读取绑定状态', '重试'],
        incomplete: ['排班表尚未绑定'],
        retained: ['飞书凭证已失效', '扫码恢复'],
        pending: ['飞书连接未完成', '继续连接'],
        connected: ['已绑定'],
        starting: ['正在连接飞书…'],
        waiting: ['请用飞书扫码授权'],
        personalDrive: ['授权个人云盘'],
        checking: ['正在核对应用权限…'],
        approval: ['等待管理员审批', '已审批，继续'],
        confirm: ['核对应用和所有者'],
        creating: ['正在绑定同步文件夹…'],
        expired: ['二维码已失效', '重新扫码'],
        resume: ['连接未完成', '继续连接'],
        error: ['连接未完成', '重新扫码'],
        disconnect: ['解除本机绑定？', '确认解除'],
        disconnecting: ['正在解除绑定…'],
        cancelling: ['正在取消…']
    };
    let session = null;
    let saved = null;

    function setupSummary({ restore, resume, personalDrive, existingFolder, existingBase }) {
        const folder = personalDrive ? '个人云盘的「小助手同步」文件夹' : '「小助手同步」';
        if (restore) return { action: '确认恢复', text: `重新关联${folder}中的排班表。` };
        if (resume) return { action: '继续初始化', text: `继续在${folder}中初始化排班表。` };
        if (personalDrive && existingBase) return { action: '确认创建', text: '使用已有多维表格，只补建排班子表。' };
        if (personalDrive && existingFolder) return { action: '确认创建', text: '在云盘已有的「小助手同步」文件夹中新建排班表。' };
        if (personalDrive) return { action: '确认创建', text: '在个人云盘创建「小助手同步」文件夹，存放排班表和直播大屏。' };
        return { action: '确认创建', text: '应用将向所有者共享「小助手同步」文件夹，并转交新建的排班表。' };
    }

    function render(settings, { busy, dirty, conflict, reviewing }) {
        saved = settings;
        panel.hidden = !saved && !session;
        const phase = session?.phase || (saved?.syncUnavailable ? 'unavailable' : saved?.bound ? 'connected'
            : saved?.pendingConnection ? 'pending' : saved?.canRestore ? 'retained' : saved?.canDisconnect ? 'incomplete' : 'idle');
        const expanded = !fields.hidden;
        panel.dataset.phase = phase;
        panel.dataset.manual = String(expanded);
        const driveScan = phase === 'waiting' && session.personalDrive;
        const [heading, label] = labels[driveScan ? 'personalDrive' : phase];
        const summary = phase === 'confirm' ? session.summary : null;
        if (title.textContent !== heading) title.textContent = heading;
        manual.hidden = Boolean(session);
        manual.disabled = busy;
        manual.setAttribute('aria-expanded', String(expanded));
        const locked = !saved || busy || dirty || reviewing || conflict;
        action.disabled = !session && locked;
        action.textContent = summary?.action || label || '';
        action.hidden = !action.textContent;
        disconnect.hidden = !['connected', 'pending', 'incomplete', 'retained'].includes(phase);
        disconnect.disabled = locked;
        cancel.hidden = !session || session.writing || phase === 'cancelling';
        image.hidden = phase !== 'waiting';
        if (image.hidden) image.removeAttribute('src');
        else if (image.getAttribute('src') !== session.qrCode) image.src = session.qrCode;
        expiry.hidden = image.hidden;
        review.hidden = phase !== 'confirm';
        byId('feishuConnectApp').textContent = review.hidden ? '' : session.appName;
        byId('feishuConnectOwner').textContent = review.hidden ? '' : session.owner;
        byId('feishuConnectSummary').textContent = summary?.text || '';
        window.setFeishuFolderLink(byId('feishuConnectFolder'), phase === 'connected' ? saved.folderUrl : '');
        const href = phase === 'connected' ? saved.bound : phase === 'approval' ? session.permissionUrl : '';
        link.hidden = !href;
        if (href) link.href = href;
        else link.removeAttribute('href');
        link.textContent = phase === 'connected' ? '打开多维表格' : '查看权限';
        message.textContent = phase === 'disconnect' ? '仅解除本机绑定，不会删除飞书云端文档。'
            : driveScan ? '请用同一飞书账号再次扫码。'
            : phase === 'waiting' ? '重装后请选择原应用，才能恢复同步。'
            : !expanded && dirty ? '请先保存手动配置。' : session?.message || '';
        message.hidden = !message.textContent;
        message.dataset.state = phase === 'error' || session?.retryError ? 'error' : '';
    }

    function stop(current) {
        clearTimeout(current.poll);
        clearTimeout(current.tick);
        current.controller?.abort();
    }

    function close() {
        if (!session) return false;
        if (!session.writing) {
            stop(session);
            void cancelSession(session.sessionId);
            session = null;
            updateControls();
        }
        return true;
    }

    async function refresh(error) {
        stop(session);
        session = null;
        if (!visible()) return updateControls();
        if (await load() && error) setStatus(requestError(error), 'error');
    }

    function failed(phase, text) {
        stop(session);
        void cancelSession(session.sessionId);
        session = { phase: session.registered ? 'resume' : phase, message: clean(text) };
        updateControls();
        action.focus();
    }

    function countdown(current) {
        if (session !== current || !current.expiresAt) return;
        const ms = current.expiresAt - Date.now();
        if (ms <= 0) return failed('expired');
        if (current.phase === 'waiting') {
            const seconds = Math.ceil(ms / 1000);
            expiry.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' 后失效';
        }
        current.tick = setTimeout(() => countdown(current), current.phase === 'waiting' ? Math.min(ms, 1000) : ms);
    }

    function receive(current, data) {
        const phase = data?.phase;
        if (data?.pendingConnection) current.registered = true;
        if (phase === 'expired' || phase === 'error') return failed(phase, data.message);
        if (phase === 'cancelled' || phase === 'connected') return refresh();
        if (!['waiting', 'checking', 'approval', 'confirm'].includes(phase) ||
            !clean(data.sessionId) || current.sessionId && data.sessionId !== current.sessionId) {
            return failed('error', '连接状态无效，请重试。');
        }
        current.sessionId = data.sessionId;
        if (phase === 'waiting') {
            const personalDrive = data.personalDrive === true;
            if (personalDrive) current.registered = true;
            current.qrCode = data.qrCode || (current.personalDrive === personalDrive && current.qrCode);
            current.personalDrive = personalDrive;
            if (!/^data:image\/svg\+xml;base64,[a-zA-Z0-9+/]+=*$/.test(current.qrCode)) {
                return failed('error', '无法读取二维码。');
            }
        } else {
            current.qrCode = '';
        }
        if (phase === 'approval') {
            current.permissionUrl = /^https:\/\/open\.feishu\.cn\//.test(data.permissionUrl) ? data.permissionUrl : '';
        }
        if (phase === 'approval' || phase === 'confirm') current.registered = true;
        if (phase === 'confirm') {
            current.summary = setupSummary(data);
            current.appName = clean(data.appName);
            current.owner = [clean(data.ownerName), clean(data.ownerId)].filter(Boolean).join(' ');
            if (!current.appName || !clean(data.ownerId)) return failed('error', '无法核对应用所有者。');
        }
        const changed = current.phase !== phase;
        current.phase = phase;
        current.writing = false;
        current.message = clean(data.message);
        if (Number.isFinite(data.expiresAt)) current.expiresAt = data.expiresAt;
        if (phase === 'waiting' && !current.expiresAt) return failed('error', '二维码有效期无效。');
        clearTimeout(current.tick);
        countdown(current);
        if (session !== current) return;
        updateControls();
        if (changed) (phase === 'approval' ? action : cancel).focus();
        if (phase === 'waiting' || phase === 'checking') {
            current.poll = setTimeout(() => {
                if (session !== current) return;
                if (Date.now() >= current.expiresAt) return failed('expired');
                void run('status');
            }, phase === 'checking' ? 500 : 1500);
        }
    }

    async function run(command) {
        const current = session;
        const body = { action: command };
        if (command === 'disconnect') {
            body.url = saved.bound;
            body.bindingRevision = saved.syncRevision;
        } else if (command !== 'start') body.sessionId = current.sessionId;
        if (command !== 'status') {
            clearTimeout(current.tick);
            current.writing = command === 'confirm' || command === 'disconnect';
            current.phase = { start: 'starting', retry: 'checking', confirm: 'creating', disconnect: 'disconnecting' }[command];
            current.message = '';
            current.retryError = false;
            updateControls();
        }
        try {
            // 启动响应才包含会话 ID，关闭后仍需用它通知服务释放会话。
            const signal = command === 'start' ? undefined : current.controller.signal;
            const data = await post(body, signal);
            if (session !== current) {
                if (command === 'start' && data?.sessionId !== session?.sessionId) void cancelSession(data?.sessionId);
                return;
            }
            if (command === 'disconnect') {
                if (data?.phase !== 'disconnected') throw new Error('未能解除本机绑定。');
                return refresh();
            }
            if (!visible() && current.writing) {
                if (data?.phase === 'approval') void cancelSession(current.sessionId);
                return refresh();
            }
            return receive(current, data);
        } catch (error) {
            if (session !== current) return;
            if (command === 'confirm' && error.status === 409 && visible()) {
                current.writing = false;
                current.retryError = true;
                current.phase = 'confirm';
                current.message = clean(requestError(error));
                countdown(current);
                updateControls();
                return;
            }
            if (current.writing) {
                if (error.status) void cancelSession(current.sessionId);
                return refresh(error);
            }
            failed('error', requestError(error));
        }
    }

    action.addEventListener('click', () => {
        if (action.disabled || action.hidden || !visible()) return;
        if (session?.expiresAt <= Date.now()) return failed('expired');
        if (session?.phase === 'confirm') return void run('confirm');
        if (session?.phase === 'approval') return void run('retry');
        if (session?.phase === 'disconnect') return void run('disconnect');
        if (saved.syncUnavailable) return void load();
        session = { phase: 'starting', registered: saved.pendingConnection, controller: new AbortController() };
        showManual(false);
        void run('start');
    });
    disconnect.addEventListener('click', () => {
        if (disconnect.disabled || disconnect.hidden || !visible()) return;
        session = { phase: 'disconnect', controller: new AbortController() };
        showManual(false);
        cancel.focus();
    });
    cancel.addEventListener('click', async () => {
        if (!session || cancel.hidden) return;
        const current = session;
        if (current.phase === 'disconnect') {
            close();
            disconnect.focus();
            return;
        }
        stop(current);
        session = { phase: 'cancelling' };
        const cancelling = session;
        updateControls();
        await cancelSession(current.sessionId);
        if (session === cancelling) await refresh();
    });
    manual.addEventListener('click', () => {
        if (!session && !manual.disabled) showManual(fields.hidden);
    });
    window.addEventListener('pagehide', close);
    return { render, close, setupSummary, get active() { return Boolean(session); } };
};
