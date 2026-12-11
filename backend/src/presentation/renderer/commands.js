(() => {
    const byId = id => document.getElementById(id);
    const trigger = byId('openCommands');
    const dialog = byId('commandsDialog');
    const clientSelect = byId('commandClient');
    const actionSelect = byId('commandAction');
    const send = byId('sendCommand');
    const feedback = byId('commandFeedback');
    const history = byId('commandHistory');
    const endpoint = '/api/control/commands';
    const actions = new Map([
        ['compass.metrics.start', '开始核心指标采集'],
        ['compass.products.start', '开始商品采集'],
        ['qianchuan.products.start', '一键采集三店商品'],
        ['qianchuan.live.start', '启动直播业绩抓取'],
        ['qianchuan.job.resume', '继续采集任务'],
        ['qianchuan.job.stop', '停止采集任务']
    ]);
    const statuses = {
        queued: '等待接收', dispatched: '已下发', succeeded: '指令已执行',
        failed: '执行失败', expired: '已过期', unknown: '回执未确认'
    };
    let clients = [];
    let commands = [];
    let reading = null;
    let timer;
    let posting = false;
    let ready = false;
    let firstList = true;
    let notice = '';
    let connectionError = '';
    let lastHistory = '';
    let sentId = '';

    const clean = value => String(value || '').replace(/\u00b7/g, ' ').trim();

    function clientName(kind, label) {
        const platform = kind === 'compass' ? '罗盘' : '千川';
        const name = clean(label);
        return !name || name.startsWith(platform) ? (name || platform) : platform + ' ' + name;
    }

    function setOptions(select, choices, placeholder, value) {
        const entries = [['', placeholder], ...choices];
        if (select.length !== entries.length || entries.some(([id, text], i) => {
            const option = select.options[i];
            return option.value !== id || option.text !== text;
        })) {
            select.replaceChildren(...entries.map(([id, text]) => new Option(text, id)));
        }
        select.value = choices.some(([id]) => id === value) ? value : '';
    }

    function renderControls() {
        const previous = clientSelect.value;
        const labels = clients.map(client => clientName(client.kind, client.label));
        const targets = clients.map((client, index) => {
            const name = labels[index];
            return [client.id, labels.indexOf(name) !== labels.lastIndexOf(name) ? name + ' (' + client.id.slice(-6) + ')' : name];
        });
        const defaultClient = firstList && clients.length === 1 ? clients[0].id : previous;
        if (clients.length) firstList = false;
        setOptions(clientSelect, targets, clients.length ? '请选择页面' : '等待页面接入', defaultClient);
        const client = clients.find(item => item.id === clientSelect.value);
        const supported = (client?.actions || []).filter(id => actions.has(id));
        setOptions(actionSelect, supported.map(id => [id, actions.get(id)]), '请选择指令', actionSelect.value);
        const busy = client && commands.some(cmd => cmd.clientId === client.id && ['queued', 'dispatched'].includes(cmd.status));
        clientSelect.disabled = !ready || posting || !clients.length;
        actionSelect.disabled = !ready || posting || !supported.length;
        send.disabled = !ready || posting || !client || !actionSelect.value || Boolean(busy);
        send.textContent = posting ? '发送中…' : '发送指令';
        if (previous && !client) notice = '所选页面已离线，请重新选择。';
        let hint = connectionError || notice;
        if (!hint && !ready) hint = '正在获取在线页面…';
        if (!hint && !clients.length) hint = '暂无在线页面。请启用新版油猴脚本，并打开或刷新罗盘直播大屏或千川页面。';
        if (!hint && busy) hint = '等待该页面执行上一条指令。';
        const latest = sentId && commands.find(cmd => cmd.id === sentId && cmd.clientId === client?.id);
        if (!hint && latest) hint = clean(latest.message) || statuses[latest.status];
        if (!hint && client && !supported.length) hint = '当前页面暂无可执行的指令。';
        if (!hint && ['qianchuan.products.start', 'qianchuan.live.start'].includes(actionSelect.value)) hint = '使用千川面板当前的采集日期范围。';
        if (feedback.textContent !== hint) feedback.textContent = hint;
        feedback.dataset.state = connectionError || notice || latest?.status === 'failed' ? 'error' : '';
    }

    function renderHistory() {
        const signature = JSON.stringify(commands);
        if (lastHistory === signature) return;
        lastHistory = signature;
        byId('commandHistoryEmpty').hidden = commands.length > 0;
        const items = commands.map(command => {
            const item = document.createElement('li');
            item.dataset.status = command.status;
            const heading = document.createElement('div');
            heading.className = 'command-history-title';
            const title = document.createElement('strong');
            title.textContent = actions.get(command.action) || '采集指令';
            const status = document.createElement('span');
            status.textContent = statuses[command.status] || '回执未确认';
            heading.append(title, status);
            const detail = document.createElement('p');
            detail.className = 'settings-status';
            const client = clients.find(target => target.id === command.clientId);
            const kind = command.kind || client?.kind || command.action.split('.')[0];
            const name = clientName(kind, command.clientLabel || client?.label);
            detail.textContent = [name, clean(command.message)].filter(Boolean).join(' ');
            item.append(heading, detail);
            return item;
        });
        history.replaceChildren(...items);
    }

    async function request(options) {
        const response = await fetch(endpoint, { cache: 'no-store', ...options });
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(clean(body?.error) || '请求失败（HTTP ' + response.status + '）');
        return body;
    }

    function stopPolling() {
        clearTimeout(timer);
        reading?.abort();
        reading = null;
    }

    async function refresh() {
        stopPolling();
        if (!dialog.open || posting) return;
        const controller = new AbortController();
        reading = controller;
        try {
            const data = await request({ signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
            if (controller.signal.aborted) return;
            if (!Array.isArray(data?.clients) || !Array.isArray(data.commands)) throw new Error('无法读取脚本状态。');
            clients = data.clients;
            commands = data.commands;
            ready = true;
            connectionError = '';
            renderHistory();
        } catch {
            if (controller.signal.aborted) return;
            ready = false;
            connectionError = '无法更新脚本状态，正在重试。';
        } finally {
            if (reading === controller) {
                reading = null;
                renderControls();
                timer = setTimeout(refresh, 2000);
            }
        }
    }

    trigger.addEventListener('click', () => {
        if (dialog.open) return;
        dialog.showModal();
        clients = [];
        commands = [];
        ready = false;
        firstList = true;
        connectionError = notice = sentId = '';
        clientSelect.value = actionSelect.value = '';
        renderControls();
        renderHistory();
        void refresh();
    });
    byId('closeCommands').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        stopPolling();
        trigger.focus({ preventScroll: true });
    });
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape') event.stopPropagation();
    });
    clientSelect.addEventListener('change', () => {
        actionSelect.value = '';
        notice = sentId = '';
        renderControls();
    });
    actionSelect.addEventListener('change', () => {
        notice = sentId = '';
        renderControls();
    });
    byId('commandForm').addEventListener('submit', async event => {
        event.preventDefault();
        if (!dialog.open || send.disabled) return;
        const payload = { clientId: clientSelect.value, action: actionSelect.value };
        stopPolling();
        posting = true;
        notice = '';
        renderControls();
        try {
            const result = await request({
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload), signal: AbortSignal.timeout(8000)
            });
            if (!result?.command?.id) throw new Error('请在指令记录中确认发送结果。');
            sentId = result.command.id;
            commands = [result.command, ...commands.filter(item => item.id !== result.command.id)];
            renderHistory();
        } catch (error) {
            notice = error instanceof TypeError || error.name === 'TimeoutError' ? '发送结果待确认，请查看指令记录。' : error.message;
        } finally {
            posting = false;
            if (dialog.open) {
                ready = false;
                renderControls();
                void refresh();
            }
        }
    });
})();
