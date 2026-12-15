const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { defaultSettingsDir } = require('../storage/settings');
const { openLiveBrowser } = require('./live-browser');

const browsers = ['chrome', 'edge', 'firefox'];
const roomPattern = /^[1-9]\d{0,29}$/;
const connectionTimeout = 90000;
const commandTimeout = 125000;

class LiveMonitorError extends Error {}

function parseRoom(value) {
    if (typeof value === 'string') {
        const input = value.trim();
        if (!input || roomPattern.test(input)) return input;
        if (URL.canParse(input)) {
            const url = new URL(input);
            const ids = url.searchParams.getAll('live_room_id');
            if (url.origin === 'https://compass.jinritemai.com' && url.pathname === '/screen/live/shop'
                && !url.username && !url.password && ids.length === 1 && roomPattern.test(ids[0])) return ids[0];
        }
    }
    throw new LiveMonitorError('请输入有效的罗盘直播大屏链接或房间号');
}

function settings(input) {
    if (typeof input?.autoStart !== 'boolean' || typeof input.products !== 'boolean'
        || !input.rooms || Object.keys(input.rooms).some(key => !browsers.includes(key))) {
        throw new LiveMonitorError('直播监控设置无效');
    }
    const rooms = Object.fromEntries(browsers.map(browser => [browser, parseRoom(input.rooms[browser])]));
    const ids = Object.values(rooms).filter(Boolean);
    if (new Set(ids).size !== ids.length) throw new LiveMonitorError('请为每个浏览器指定不同的直播间');
    return { rooms, autoStart: input.autoStart, products: input.products };
}

function fail(run, message) {
    run.state = 'error';
    run.message = message.replace(/[\x00-\x1f\x7f\u00b7]+/g, ' ').trim().slice(0, 128);
}

class LiveMonitor {
    constructor(directory = defaultSettingsDir(), open = openLiveBrowser, now = Date.now) {
        this.file = path.join(directory, 'live-monitor.json');
        this.open = open;
        this.now = now;
        this.config = { rooms: { chrome: '', edge: '', firefox: '' }, autoStart: false, products: true };
        this.runs = new Map();
        this.warning = '';
    }

    async restore() {
        try {
            this.config = settings(JSON.parse(fs.readFileSync(this.file, 'utf8')));
        } catch (error) {
            if (error.code !== 'ENOENT') this.warning = '无法读取直播监控设置，请重新保存';
            return;
        }
        if (this.config.autoStart) await this.start();
    }

    save(input) {
        const next = settings(input);
        const temp = this.file + '.' + randomUUID() + '.tmp';
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
            fs.writeFileSync(temp, JSON.stringify(next) + '\n', { flag: 'wx', mode: 0o600 });
            fs.renameSync(temp, this.file);
        } finally {
            fs.rmSync(temp, { force: true });
        }
        this.config = next;
        this.warning = '';
    }

    expire() {
        const now = this.now();
        for (const run of this.runs.values()) {
            if (run.state === 'error') continue;
            if (now - run.lastSeen > connectionTimeout) {
                fail(run, run.clientId ? '大屏已断开' : '未连接脚本，请检查登录和油猴');
            } else if (run.state === 'loading' && now - run.since > connectionTimeout) {
                fail(run, '大屏加载超时，请检查直播间');
            } else if (run.commandId && now - run.since > commandTimeout) {
                fail(run, '未收到采集回执，请检查大屏');
            }
        }
    }

    view() {
        this.expire();
        const sessions = {};
        for (const browser of browsers) {
            const run = this.runs.get(browser);
            sessions[browser] = {
                state: run?.state || 'idle', roomId: run?.roomId || '', message: run?.message || '',
                changed: Boolean(run && run.target !== this.config.rooms[browser])
            };
        }
        return { config: this.config, sessions, warning: this.warning };
    }

    roomInUse(browser, roomId) {
        return browsers.some(id => {
            if (id === browser) return false;
            const run = this.runs.get(id);
            return this.config.rooms[id] === roomId || (run?.roomId === roomId &&
                (run.state !== 'error' || (run.clientId && this.now() - run.lastSeen < connectionTimeout)));
        });
    }

    async start(browser) {
        if (browser !== undefined && !browsers.includes(browser)) throw new LiveMonitorError('无效的浏览器');
        this.expire();
        await Promise.all((browser ? [browser] : browsers).map(async id => {
            const previous = this.runs.get(id);
            const target = this.config.rooms[id];
            if (previous && previous.target === target && previous.state !== 'error') return;
            const now = this.now();
            const retry = previous?.clientId && previous.target === target && now - previous.lastSeen < connectionTimeout;
            const roomId = retry ? previous.roomId : target;
            if (roomId && this.roomInUse(id, roomId)) {
                this.runs.set(id, { state: 'error', target, roomId, message: '其他浏览器已在监控此直播间' });
                return;
            }
            if (retry) {
                Object.assign(previous, {
                    state: 'loading', message: '', commandId: '', since: now, products: this.config.products
                });
                return;
            }
            const run = {
                browser: id, token: randomUUID(), target, roomId, state: 'opening', since: now, lastSeen: now,
                products: this.config.products
            };
            this.runs.set(id, run);
            try {
                await this.open(id, target, run.token);
                if (run.state === 'opening') run.state = 'waiting';
            } catch (error) {
                fail(run, error.message || '浏览器启动失败');
            }
        }));
    }

    discover({ token, roomId, error }) {
        this.expire();
        const run = [...this.runs.values()].find(item => item.token === token);
        if (!run || run.roomId || !['opening', 'waiting', 'finding'].includes(run.state)
            || typeof roomId !== 'string' || typeof error !== 'string') return false;
        run.lastSeen = this.now();
        if (error) {
            fail(run, error);
            return false;
        }
        if (!roomId) {
            run.state = 'finding';
            return true;
        }
        if (!roomPattern.test(roomId)) return false;
        if (this.roomInUse(run.browser, roomId)) {
            fail(run, '直播间重复，请检查当前店铺');
            return false;
        }
        run.roomId = roomId;
        run.state = 'waiting';
        return true;
    }

    onPoll({ launch, clientId, receipt }, accepted, submit) {
        this.expire();
        const run = [...this.runs.values()].find(item => item.token === launch.token);
        if (!run || !run.roomId || run.roomId !== launch.roomId) return;
        if (run.clientId && run.clientId !== clientId) {
            if (run.clientId !== launch.previousClientId || this.now() - run.lastSeen > connectionTimeout) return;
            Object.assign(run, {
                clientId: '', commandId: '', state: 'loading', message: '', products: this.config.products
            });
        }
        run.lastSeen = this.now();
        if (run.state === 'error' || run.state === 'ready') return;
        if (!run.clientId) {
            run.clientId = clientId;
            run.state = 'loading';
            run.since = this.now();
        }
        if (run.commandId) {
            if (!accepted || receipt.id !== run.commandId) return;
            run.commandId = '';
            if (receipt.status !== 'succeeded') {
                fail(run, receipt.message || '采集配置失败');
                return;
            }
            if (run.state === 'products' || !run.products) {
                run.state = 'ready';
                return;
            }
        } else if (!launch.ready) return;
        const next = run.state === 'metrics' ? 'products' : 'metrics';
        try {
            const { command } = submit({ clientId, action: 'compass.' + next + '.start' });
            run.state = next;
            run.commandId = command.id;
            run.since = this.now();
        } catch (error) {
            fail(run, error.message);
        }
    }
}

module.exports = { LiveMonitor, LiveMonitorError };
