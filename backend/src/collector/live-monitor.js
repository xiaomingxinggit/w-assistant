const { randomUUID } = require('node:crypto');
const { openLiveBrowser } = require('./live-browser');
const { LiveSettings, LiveMonitorError, browsers, availableShops, roomPattern } = require('./live-settings');
const connectionTimeout = 90000;
const commandTimeout = 125000;
const upgradeMessage = '请更新油猴脚本至 v1.26.0 或更高版本';

function fail(run, message) {
    run.state = 'error';
    run.message = message.replace(/[\x00-\x1f\x7f\u00b7]+/g, ' ').trim().slice(0, 128);
}

function loading(now, clientId = '') {
    return { state: 'loading', clientId, message: '', commandId: '', since: now, lastSeen: now };
}

function connected(page, now) {
    return page?.clientId && now - page.lastSeen <= connectionTimeout;
}

function statusPage(run) {
    const products = run?.productPage;
    if (!products || run.state === 'error') return run;
    return products.state === 'error' || run.state === 'ready' ? products : run;
}

class LiveMonitor extends LiveSettings {
    constructor(directory, open = openLiveBrowser, now = Date.now) {
        super(directory);
        this.open = open;
        this.now = now;
        this.runs = new Map();
    }

    expire() {
        const now = this.now();
        for (const run of this.runs.values()) {
            for (const page of [run, run.productPage]) {
                if (!page || page.state === 'error') continue;
                if (now - page.lastSeen > connectionTimeout) {
                    fail(page, page.clientId ? '大屏已断开' : '未连接脚本，请检查登录和油猴');
                } else if (page.state === 'loading' && now - page.since > connectionTimeout) {
                    fail(page, '大屏加载超时，请检查直播间');
                } else if (page.commandId && now - page.since > commandTimeout) {
                    fail(page, '未收到采集回执，请检查大屏');
                }
            }
        }
    }

    matchesTarget(run) {
        return run.target === this.config.rooms[run.browser] && run.shop === this.config.shops[run.browser];
    }

    managed() {
        return this.runs.size > 0 || browsers.some(id => this.config.rooms[id] || this.config.shops[id]);
    }

    view() {
        this.expire();
        const sessions = {};
        for (const browser of browsers) {
            const run = this.runs.get(browser);
            const page = statusPage(run);
            let message = page?.message || '';
            if (run?.split && page.state === 'error') message = (page === run ? '直播页 ' : '商品页 ') + message;
            if (page && page !== run && page.state === 'loading') message = '等待商品页接入';
            sessions[browser] = {
                state: page?.state || 'idle', roomId: run?.roomId || '', message,
                changed: Boolean(run && !this.matchesTarget(run))
            };
        }
        return { config: this.config, availableShops, sessions, warning: this.warning };
    }

    roomInUse(browser, roomId) {
        return browsers.some(id => {
            if (id === browser) return false;
            const run = this.runs.get(id);
            return this.config.rooms[id] === roomId || (run?.roomId === roomId &&
                (statusPage(run).state !== 'error' || connected(run, this.now()) || connected(run.productPage, this.now())));
        });
    }

    async start(browser) {
        if (browser !== undefined && !browsers.includes(browser)) throw new LiveMonitorError('无效的浏览器');
        this.expire();
        await Promise.all((browser ? [browser] : browsers).map(async id => {
            const previous = this.runs.get(id);
            const target = this.config.rooms[id];
            const shop = this.config.shops[id];
            const sameTarget = previous && this.matchesTarget(previous);
            if (sameTarget && statusPage(previous).state !== 'error') return;
            const now = this.now();
            const retry = sameTarget && (connected(previous, now) || connected(previous.productPage, now));
            const roomId = retry ? previous.roomId : target;
            if (roomId && this.roomInUse(id, roomId)) {
                this.runs.set(id, { browser: id, state: 'error', target, shop, roomId, message: '其他浏览器已在监控此直播间' });
                return;
            }
            const run = retry ? previous : {
                browser: id, token: randomUUID(), target, shop, roomId, state: 'opening', since: now, lastSeen: now,
                products: this.config.products, retired: new Set()
            };
            if (retry) {
                run.products = this.config.products;
                for (const page of [run, run.productPage]) {
                    if (page?.clientId && (!connected(page, now) || (page !== run && !run.products))) {
                        run.retired.add(page.clientId);
                    }
                }
                if (run.state === 'error') Object.assign(run, loading(now, connected(run, now) ? run.clientId : ''));
                if (!run.products) delete run.productPage;
                else if (run.split && (!run.productPage || run.productPage.state === 'error')) {
                    run.productPage = loading(now, connected(run.productPage, now) ? run.productPage.clientId : '');
                }
                if (run.clientId) return;
            }
            this.runs.set(id, run);
            try {
                await this.open(id, roomId, run.token);
                if (run.state === 'opening') run.state = 'waiting';
            } catch (error) {
                fail(run, error.message || '浏览器启动失败');
            }
        }));
    }

    runForToken(token) {
        return token && [...this.runs.values()].find(item => item.token === token);
    }

    discoveryResponse(input) {
        const accepted = this.discover(input);
        const shop = accepted && !input.roomId && !input.waiting && this.runForToken(input.token).shop;
        return shop ? { accepted, shop } : { accepted };
    }

    discover({ token, roomId, error, waiting = false, shop }) {
        this.expire();
        const run = this.runForToken(token);
        if (!run || run.roomId || !this.matchesTarget(run)
            || !['opening', 'waiting', 'finding'].includes(run.state)) return false;
        if (waiting ? roomId || error : typeof roomId !== 'string' || typeof error !== 'string') return false;
        if (run.shop && (waiting || roomId) && shop !== run.shop) {
            fail(run, shop ? '当前店铺与指定店铺不一致' : upgradeMessage);
            return false;
        }
        run.lastSeen = this.now();
        run.message = waiting ? '本店未开播，等待开播' : '';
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

    currentRun(launch) {
        const run = this.runForToken(launch.token);
        if (run && run.roomId === launch.roomId && this.matchesTarget(run)) return run;
    }

    ownsPage(launch, clientId) {
        const run = this.currentRun(launch);
        const page = launch.role === 'products' ? run?.productPage : run;
        return page?.clientId === clientId && connected(page, this.now());
    }

    bindPage({ launch, clientId }) {
        this.expire();
        const run = this.currentRun(launch);
        if (!run || run.retired.has(clientId)) return false;
        if (launch.protocol !== 2) {
            const page = launch.role === 'products' ? run.productPage : run;
            if (page && !page.clientId) fail(page, upgradeMessage);
            return false;
        }
        const now = this.now();
        if (!run.split) {
            if (launch.role !== 'metrics' || run.state === 'error') return false;
            run.split = true;
            if (run.products) run.productPage = loading(now);
        }
        const page = launch.role === 'products' ? run.productPage : run;
        const other = page === run ? run.productPage : run;
        if (!page || other?.clientId === clientId) return false;
        if (page.clientId && !connected(page, now)) return false;
        if (page.clientId !== clientId) {
            if (page.clientId) {
                if (page.clientId !== launch.previousClientId) return false;
                run.retired.add(page.clientId);
            } else if (page.state === 'error' || run.retired.has(launch.previousClientId)) return false;
            Object.assign(page, loading(now, clientId));
        }
        page.lastSeen = now;
        return true;
    }

    onPoll(input, accepted, submit) {
        const run = this.currentRun(input.launch);
        const page = input.launch.role === 'products' ? run.productPage : run;
        if (page.state === 'error') return;
        if (page.state !== 'ready') this.configure(page, input, accepted, submit);
        const other = run.productPage;
        if (page === run && page.state !== 'error' && other?.state === 'loading' && !other.clientId) {
            return { openProducts: true, openProductsId: String(other.since) };
        }
    }

    configure(page, { launch, clientId, receipt }, accepted, submit) {
        if (page.commandId) {
            if (!accepted || receipt.id !== page.commandId) return;
            page.commandId = '';
            if (receipt.status !== 'succeeded') {
                fail(page, receipt.message || '采集配置失败');
                return;
            }
            page.state = 'ready';
            return;
        } else if (!launch.ready) return;
        try {
            const { command } = submit({ clientId, action: 'compass.' + launch.role + '.start' });
            page.state = launch.role;
            page.commandId = command.id;
            page.since = this.now();
        } catch (error) {
            fail(page, error.message);
        }
    }
}

module.exports = { LiveMonitor, LiveMonitorError };
