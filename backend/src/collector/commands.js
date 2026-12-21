const { randomUUID } = require('node:crypto');
const { localRequestOrigin, hasDashboardOrigin } = require('./local-request');
const { LiveMonitorError } = require('./live-settings');

const controlPath = '/api/control/commands';
const pollPath = '/api/sentinel/commands/poll';
const liveControlPath = '/api/control/live-monitor';
const previewPath = '/api/control/live-preview';
const transcriptionPath = '/api/control/live-transcription';
const discoveryPath = '/api/sentinel/live-monitor';
const onlineMs = 75_000;
const receiptDeadlineMs = 120_000;
const historyLimit = 100;
const actionsByKind = new Map([
    ['compass', ['compass.metrics.start', 'compass.products.start']],
    ['qianchuan', ['qianchuan.products.start', 'qianchuan.live.start', 'qianchuan.job.resume', 'qianchuan.job.stop']]
]);
const platformOrigins = new Map([
    ['https://compass.jinritemai.com', 'compass'],
    ['https://qianchuan.jinritemai.com', 'qianchuan']
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const targetId = /^[a-zA-Z0-9:_-]{1,128}$/;

class CommandError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function hasOnlyFields(value, fields) {
    return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => fields.includes(key));
}

function displayText(value, length) {
    return value.replace(/[\x00-\x1f\x7f\u00b7]+/g, ' ').trim().slice(0, length);
}

function active(command) {
    return command.status === 'queued' || command.status === 'dispatched';
}

class ScriptCommands {
    constructor(now = Date.now, liveMonitor) {
        this.now = now;
        this.liveMonitor = liveMonitor;
        this.clients = new Map();
        this.commands = new Map();
    }

    currentClient(client, now) {
        if (this.liveMonitor && client.info.kind === 'compass') {
            if (!this.liveMonitor.bindPage) return false;
            if (client.launch) return this.liveMonitor.ownsPage(client.launch, client.info.id);
            if (this.liveMonitor.managed()) return false;
        }
        return now - client.lastSeen < onlineMs;
    }

    acceptsStream(stream, roomId, eventType) {
        if (this.liveMonitor && !this.liveMonitor.bindPage) return false;
        if (stream === undefined) return !this.liveMonitor?.managed();
        if (!hasOnlyFields(stream, ['clientId', 'clientKey'])) return false;
        const client = this.clients.get(stream.clientId);
        if (!client || client.key !== stream.clientKey || client.launch?.protocol !== 2
            || client.launch.roomId !== roomId || !this.currentClient(client, this.now())) return false;
        if (eventType === undefined) return true;
        return typeof eventType === 'string' && eventType.length > 0
            && (client.launch.role === 'products') === (eventType === 'PRODUCT_LIST');
    }

    expire(now) {
        for (const [id, client] of this.clients) {
            if (!this.currentClient(client, now)) this.clients.delete(id);
        }
        for (const command of this.commands.values()) {
            if (command.status === 'queued' && now - command.queuedAt >= onlineMs) {
                command.status = 'expired';
                command.message = '页面未及时领取指令。';
            } else if (command.status === 'dispatched' && now - command.dispatchedAt >= receiptDeadlineMs) {
                command.status = 'unknown';
                command.message = '未收到执行回执，请查看目标页面。';
            }
        }
    }

    snapshot() {
        this.expire(this.now());
        return {
            clients: Array.from(this.clients.values(), client => client.info),
            commands: Array.from(this.commands.values(), publicCommand).reverse()
        };
    }

    hasActiveWork() {
        this.expire(this.now());
        return [...this.commands.values()].some(active) || [...this.clients.values()].some(client => client.collecting);
    }

    submit(input) {
        if (!hasOnlyFields(input, ['clientId', 'action']) || typeof input.clientId !== 'string' || !targetId.test(input.clientId)
            || typeof input.action !== 'string') throw new CommandError(400, '请选择目标页面和采集指令。');
        const { clientId, action } = input;
        const now = this.now();
        this.expire(now);
        const client = this.clients.get(clientId);
        if (!client) throw new CommandError(409, '目标页面已离线，请重新选择。');
        if (!client.info.actions.includes(action)) throw new CommandError(400, '当前页面不支持这项操作。');
        const history = [...this.commands.values()];
        if (history.some(command => command.clientId === clientId && active(command))) {
            throw new CommandError(409, '请等待上一条指令的执行回执。');
        }
        if (history.length >= historyLimit) {
            const oldest = history.find(command => !active(command));
            if (!oldest) throw new CommandError(429, '待执行的指令过多，请稍后再试。');
            this.commands.delete(oldest.id);
        }
        const command = {
            id: randomUUID(), clientId, clientLabel: client.info.label, kind: client.info.kind, action,
            key: client.key, queuedAt: now, status: 'queued', message: ''
        };
        this.commands.set(command.id, command);
        return { command: publicCommand(command) };
    }

    poll(input, origin, collecting = false) {
        if (!hasOnlyFields(input, ['clientId', 'clientKey', 'kind', 'label', 'actions', 'receipt', 'launch'])) {
            throw new CommandError(400, '油猴客户端信息无效。');
        }
        const { clientId, clientKey, kind, label, actions, receipt, launch } = input;
        if (launch !== undefined && (kind !== 'compass' || !hasOnlyFields(launch, ['token', 'roomId', 'ready', 'previousClientId', 'role', 'protocol'])
            || (launch.protocol !== undefined && (launch.protocol !== 2 || !launch.role))
            || (launch.role !== undefined && !['metrics', 'products'].includes(launch.role))
            || (launch.previousClientId !== undefined && (typeof launch.previousClientId !== 'string' || !uuid.test(launch.previousClientId)))
            || typeof launch.token !== 'string' || !uuid.test(launch.token) || typeof launch.ready !== 'boolean'
            || typeof launch.roomId !== 'string' || !/^[1-9]\d{0,29}$/.test(launch.roomId))) {
            throw new CommandError(400, '直播启动信息无效');
        }
        const allowed = actionsByKind.get(kind);
        if (!allowed || typeof clientId !== 'string' || !targetId.test(clientId) || typeof clientKey !== 'string' || !uuid.test(clientKey)
            || typeof label !== 'string' || !displayText(label, 128) || !Array.isArray(actions)
            || actions.length > allowed.length || !actions.every(action => allowed.includes(action))) {
            throw new CommandError(400, '油猴客户端信息或指令类型无效。');
        }
        if (platformOrigins.has(origin) && platformOrigins.get(origin) !== kind) throw new CommandError(403, '页面类型与来源不符。');
        if (kind === 'compass' && this.liveMonitor && !this.liveMonitor.bindPage) return { command: null, streamAccepted: false };
        if (receipt !== undefined && (!hasOnlyFields(receipt, ['id', 'status', 'message']) || typeof receipt.id !== 'string'
            || !uuid.test(receipt.id) || !['succeeded', 'failed'].includes(receipt.status) || typeof receipt.message !== 'string')) {
            throw new CommandError(400, '执行回执无效。');
        }
        const now = this.now();
        this.expire(now);
        const client = this.clients.get(clientId);
        if (client && (client.key !== clientKey || client.info.kind !== kind || client.launch?.token !== launch?.token
            || client.launch?.roomId !== launch?.roomId || client.launch?.role !== launch?.role)) {
            throw new CommandError(403, '页面身份已变更。');
        }
        if (!client && this.clients.size >= 64) throw new CommandError(429, '在线页面过多，请稍后再试。');
        const available = launch?.role ? actions.filter(action => action === 'compass.' + launch.role + '.start') : actions;
        const result = { command: null };
        if (launch && (this.liveMonitor || launch.protocol === 2)) {
            result.streamAccepted = Boolean(this.liveMonitor && (available.length || client) && this.liveMonitor.bindPage(input));
            if (!result.streamAccepted) return result;
        } else if (kind === 'compass' && this.liveMonitor?.managed()) {
            return { command: null, streamAccepted: false };
        }
        const info = { id: clientId, kind, label: displayText(label, 128), actions: [...new Set(available)] };
        this.clients.set(clientId, {
            key: clientKey, lastSeen: now, info, launch: launch && { ...launch },
            collecting: kind === 'qianchuan' && collecting
        });
        if (receipt) {
            const entry = this.commands.get(receipt.id);
            const owned = entry && entry.clientId === clientId && entry.key === clientKey;
            if (owned && (entry.status === 'dispatched' || entry.status === 'unknown')) {
                entry.status = receipt.status;
                entry.message = displayText(receipt.message, 256);
            }
            result.receiptAccepted = Boolean(owned && entry.status === receipt.status);
        }
        if (launch && available.length) {
            Object.assign(result, this.liveMonitor?.onPoll(input, result.receiptAccepted, task => this.submit(task)));
        }
        const next = [...this.commands.values()].find(entry => entry.clientId === clientId && entry.key === clientKey && active(entry));
        if (next) {
            if (next.status === 'queued' && !available.includes(next.action)) {
                next.status = 'failed';
                next.message = '目标页面当前无法执行这项操作。';
            } else {
                next.dispatchedAt ??= now;
                next.status = 'dispatched';
                result.command = { id: next.id, action: next.action };
            }
        }
        return result;
    }
}

function publicCommand({ id, clientId, clientLabel, kind, action, status, message }) {
    return { id, clientId, clientLabel, kind, action, status, message };
}

function allowedRequest(req, pathname) {
    const localOrigin = localRequestOrigin(req, pathname);
    if (!localOrigin) return false;
    if (pathname === pollPath || pathname === discoveryPath) {
        const { origin } = req.headers;
        if (pathname === discoveryPath && platformOrigins.get(origin) === 'qianchuan') return false;
        return req.headers['x-w-assistant-client'] === '1' && (origin === undefined || platformOrigins.has(origin)
            || /^chrome-extension:\/\/[a-p]{32}$/.test(origin) || (origin.startsWith('moz-extension://') && uuid.test(origin.slice('moz-extension://'.length))));
    }
    return hasDashboardOrigin(req, localOrigin, req.method === 'POST');
}

async function readBody(req, limit = 4096) {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new CommandError(415, '指令接口只接受 JSON。');
    if (Number(req.headers['content-length']) > limit) throw new CommandError(413, '指令内容过长。');
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > limit) throw new CommandError(413, '指令内容过长。');
        chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new CommandError(400, '请输入有效的 JSON。'); }
}

async function handleTranscription(service, body) {
    if (!service) throw new CommandError(404, '请先启用 Chrome 直播监控');
    const { targets, ids } = body || {};
    if (body?.action === 'start' && hasOnlyFields(body, ['action', 'targets']) &&
        Array.isArray(targets) && targets.length > 0 && targets.length <= 3 &&
        targets.every(target => hasOnlyFields(target, ['browser', 'roomId'])) &&
        new Set(targets.map(target => target.browser)).size === targets.length) {
        service.start(targets);
    } else if (body?.action === 'stop' && hasOnlyFields(body, ['action', 'ids']) &&
        Array.isArray(ids) && ids.length > 0 && ids.length <= 3 && ids.every(id => typeof id === 'string' && uuid.test(id))) {
        await service.stop(ids);
    } else if (body?.action === 'install' && hasOnlyFields(body, ['action'])) {
        service.install();
    } else if (body?.action === 'history' && hasOnlyFields(body, ['action'])) {
        return { items: await service.store.list() };
    } else if (body?.action === 'read' && hasOnlyFields(body, ['action', 'id']) &&
        typeof body.id === 'string' && uuid.test(body.id)) {
        const item = await service.store.read(body.id);
        if (!item) throw new CommandError(404, '未找到转录记录');
        return item;
    } else throw new CommandError(400, '转录操作无效');
    return service.view();
}

async function handleCommandRequest(req, res, pathname, commands, transcription) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
        if (!allowedRequest(req, pathname)) throw new CommandError(403, '请从本机总控或采集脚本访问。');
        if (pathname === controlPath && req.method === 'GET') return res.end(JSON.stringify(commands.snapshot()));
        const monitor = commands.liveMonitor;
        if ((pathname === liveControlPath || pathname === discoveryPath) && !monitor) {
            throw new CommandError(404, '请在本机总控启动直播监控');
        }
        if (pathname === liveControlPath && req.method === 'GET') return res.end(JSON.stringify(monitor.view()));
        if (req.method !== 'POST') {
            res.setHeader('Allow', pathname === controlPath || pathname === liveControlPath ? 'GET, POST' : 'POST');
            throw new CommandError(405, '请求方式不支持。');
        }
        const body = await readBody(req, pathname === previewPath ? 32768 : 4096);
        if (pathname === transcriptionPath) return res.end(JSON.stringify(await handleTranscription(transcription, body)));
        if (pathname === previewPath) {
            if (!monitor?.preview) throw new CommandError(404, '请先启用 Chrome 直播监控');
            if (!hasOnlyFields(body, ['action', 'browser', 'roomId', 'id', 'offer'])
                || typeof body.id !== 'string' || !uuid.test(body.id)) throw new CommandError(400, '画面请求无效');
            const cancel = new AbortController();
            const abort = () => cancel.abort();
            res.once('close', abort);
            try {
                const result = await monitor.preview(body, cancel.signal);
                if (!res.destroyed) res.end(JSON.stringify(result));
            } finally {
                res.off('close', abort);
            }
            return;
        }
        if (pathname === pollPath) {
            const collecting = req.headers['x-w-assistant-collecting'] === '1';
            return res.end(JSON.stringify(commands.poll(body, req.headers.origin, collecting)));
        }
        if (pathname === discoveryPath) {
            if (!monitor.discoveryResponse) return res.end(JSON.stringify({ accepted: false }));
            if (!hasOnlyFields(body, ['token', 'roomId', 'error', 'waiting', 'shop'])
                || (body.shop !== undefined && typeof body.shop !== 'string')
                || (body.waiting !== undefined && typeof body.waiting !== 'boolean')) {
                throw new CommandError(400, '大屏信息无效');
            }
            return res.end(JSON.stringify(monitor.discoveryResponse(body)));
        }
        if (pathname === liveControlPath) {
            if (['start', 'initialize', 'stop'].includes(body?.action) && typeof monitor[body.action] === 'function'
                && hasOnlyFields(body, ['action', 'browser'])) await monitor[body.action](body.browser);
            else if (body?.action === 'save' && hasOnlyFields(body, ['action', 'config'])) await monitor.save(body.config);
            else throw new CommandError(400, '不支持的直播监控操作');
            return res.end(JSON.stringify(monitor.view()));
        }
        const result = commands.submit(body);
        res.writeHead(202).end(JSON.stringify(result));
    } catch (error) {
        if (res.destroyed) return;
        req.resume();
        if (error instanceof LiveMonitorError) return res.writeHead(400).end(JSON.stringify({ error: error.message }));
        const known = error instanceof CommandError;
        res.writeHead(known ? error.status : 500).end(JSON.stringify({ error: known ? error.message : '指令服务暂不可用。' }));
    }
}

module.exports = {
    controlPath, pollPath, liveControlPath, previewPath, transcriptionPath, discoveryPath, ScriptCommands, handleCommandRequest
};
