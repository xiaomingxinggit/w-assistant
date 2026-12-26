const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { LiveSettings, LiveMonitorError, browsers, availableShops, roomPattern } = require('./live-settings');
const { watchNoticeOverlays } = require('./notice-overlays');
const { launchChrome } = require('./live-chrome');
const { requestPreview } = require('./live-preview');

const overview = 'https://compass.jinritemai.com/shop/live-overview';
const doudian = 'https://fxg.jinritemai.com/ffa/mshop/homepage/index';
const navigation = { waitUntil: 'domcontentloaded', timeout: 45000 };
const defaultShops = { chrome: 'chikoku官方旗舰店', edge: 'chikoku鞋类旗舰店', firefox: 'chikoku女鞋旗舰店' };

async function login(page, { signal }) {
    await page.goto(doudian, navigation);
    while (!page.isClosed()) {
        signal.throwIfAborted();
        const url = new URL(page.url());
        if (url.origin === 'https://fxg.jinritemai.com' && url.pathname.startsWith('/ffa/')) {
            const home = page.getByText(/^(巨量千川|电商罗盘|抖音电商罗盘|店铺管理|订单管理)$/).first();
            if (await home.isVisible().catch(() => false)) return;
        }
        await delay(1000, undefined, { signal });
    }
    throw new Error('已关闭登录页');
}

function markLoginWindow(name) {
    if (window !== top || !/(^|\.)jinritemai\.com$/.test(location.hostname)) return;
    const label = '【' + name + '】';
    function mark() {
        if (!document.title.startsWith(label)) document.title = label + ' ' + document.title;
    }
    document.addEventListener('DOMContentLoaded', () => {
        mark();
        new MutationObserver(mark).observe(document.head, { subtree: true, childList: true, characterData: true });
    }, { once: true });
}

function safeMessage(error, embedded) {
    const message = error?.message || '';
    if (embedded && /^browserType\.|^chromium\./.test(message)) return '无法连接内置浏览器，请重试';
    if (/Executable doesn't exist|distribution 'chrome' is not found/i.test(message)) return '请先安装 Google Chrome';
    if (/ProcessSingleton|profile.*in use|user data directory is already in use/i.test(message)) return '此店铺的 Chrome 正在使用，请关闭该店窗口后重试';
    if (/^browserType\.|^chromium\./.test(message)) return '无法启动专用 Chrome，请检查安装或关闭该店旧窗口';
    if (/^[\u4e00-\u9fff]/u.test(message) && !/[\r\n]|https?:|[A-Za-z]:\\/.test(message)) return message.replace(/\u00b7/g, ' ').slice(0, 120);
    return '页面连接异常，请检查网络或登录状态后重试';
}

class ManagedLive extends LiveSettings {
    constructor(directory, { emit, release, beforeClose, drivers = {}, embedded }) {
        super(directory);
        this.config.shops = { ...defaultShops };
        this.root = !directory && process.env.LOCALAPPDATA
            ? path.join(process.env.LOCALAPPDATA, 'w-assistant', 'live-chrome')
            : path.join(path.dirname(this.file), 'live-chrome');
        this.emit = emit;
        this.release = release;
        this.beforeClose = beforeClose;
        this.drivers = drivers;
        this.embedded = embedded;
        this.runs = new Map();
        this.archiveShops = new Set();
        this.transitions = new Map();
    }

    view() {
        const sessions = {};
        for (const id of browsers) {
            const run = this.runs.get(id);
            const monitorTabs = run?.context?.pages().filter(tab => {
                const url = new URL(tab.url());
                return url.origin === 'https://compass.jinritemai.com' && url.pathname === '/screen/live/shop'
                    && url.searchParams.get('live_room_id') === run.roomId;
            }).length || 0;
            sessions[id] = {
                state: run?.state || 'idle', message: run?.message || '', roomId: run?.roomId || '', monitorTabs,
                initializing: !!run?.initializing, changed: !!run && !this.matches(id, run)
            };
        }
        return { config: this.config, availableShops, sessions, warning: this.warning, preview: true, embedded: !!this.embedded };
    }

    preview(input, signal) {
        const run = this.runs.get(input.browser);
        return requestPreview(run && this.matches(input.browser, run) ? run : null, input, signal);
    }

    matches(id, run) {
        return run.shop === this.config.shops[id] && run.target === this.config.rooms[id]
            && run.products === this.config.products;
    }

    async save(input) {
        super.save(input);
        await Promise.all(browsers.filter(id => this.runs.has(id) && !this.matches(id, this.runs.get(id)))
            .map(id => this.stop(id)));
    }

    async each(browser, operation) {
        if (browser !== undefined && !browsers.includes(browser)) throw new LiveMonitorError('请选择有效的监控窗口');
        await Promise.all((browser ? [browser] : browsers).map(id => {
            const previous = this.transitions.get(id) || Promise.resolve();
            const pending = previous.catch(() => {}).then(() => operation(id));
            this.transitions.set(id, pending);
            return pending;
        }));
    }

    initialize(browser) { return this.each(browser, id => this.begin(id, true)); }
    start(browser) { return this.each(browser, id => this.begin(id, false)); }
    stop(browser) { return this.each(browser, id => this.close(id)); }

    revoke(run) {
        if (run.signal.aborted) return;
        run.controller.abort();
        clearInterval(run.timer);
        for (const capture of run.captures) capture.stop();
        if (run.roomId) this.release(run.roomId);
    }

    async close(id) {
        const run = this.runs.get(id);
        if (!run) return;
        run.state = 'stopping';
        if (!run.signal.aborted) await this.beforeClose?.(run);
        this.revoke(run);
        const session = await run.launch.catch(() => null);
        if (session) {
            try { await session.close(); } catch {
                run.state = 'error';
                run.message = this.embedded ? '内置监控页关闭失败，请重试' : 'Chrome 关闭失败，请关闭该店窗口后重试';
                throw new LiveMonitorError(run.message);
            }
        }
        this.runs.delete(id);
    }

    fail(run, error) {
        if (run.signal.aborted) return;
        run.state = 'error';
        run.message = safeMessage(error, this.embedded);
        this.revoke(run);
    }

    async begin(id, initializing) {
        if (this.archiveShops.has(this.config.shops[id])) throw new LiveMonitorError('该店正在同步直播大屏，请稍后启动监控');
        const old = this.runs.get(id);
        if (old && this.matches(id, old) && !old.signal.aborted) {
            if (!initializing && old.initializing) {
                old.initializing = false;
                old.resume();
            }
            if (old.state === 'login' || initializing) {
                if (this.embedded) old.session?.focus(old.page);
                else await old.page?.bringToFront().catch(() => {});
            }
            return;
        }
        if (old) await this.close(id);
        const controller = new AbortController();
        const { promise, resolve } = Promise.withResolvers();
        const run = {
            state: 'opening', shop: this.config.shops[id], target: this.config.rooms[id],
            products: this.config.products, initializing, resume: resolve, controller,
            signal: controller.signal, captures: [], id
        };
        this.runs.set(id, run);
        run.launch = this.open(run);
        run.signal.addEventListener('abort', resolve, { once: true });
        this.connect(run, initializing, promise).catch(error => this.fail(run, error));
    }

    async open({ shop, id, signal }) {
        const position = browsers.indexOf(id);
        const name = shop || 'slot-' + (position + 1);
        if (this.embedded) return this.embedded.open(name, signal);
        const profile = path.join(this.root, name);
        const args = ['--window-size=1440,960', '--window-position=' + (50 * position) + ',' + (40 * position)];
        if (!this.drivers.launchPersistentContext) return launchChrome(profile, { args, signal });
        const context = await this.drivers.launchPersistentContext(profile, {
            channel: 'chrome', headless: false, viewport: null, chromiumSandbox: true, timeout: 30000, args
        });
        return { context, close: () => context.close() };
    }

    async connect(run, initialize, resume) {
        const { signal, shop, target } = run;
        const session = run.session = await run.launch;
        signal.throwIfAborted();
        const context = run.context = session.context;
        const closed = () => this.fail(run, new Error('监控页已关闭，请重新启动'));
        context.once('close', closed);
        const page = run.page = session.page || context.pages().find(tab => tab.url() === 'about:blank') || await context.newPage();
        const onState = (state, message = '') => {
            if (signal.aborted) return;
            if (this.embedded && run.state !== state) {
                if (state === 'login') session.show(page);
                else if (run.state === 'login') session.resume();
            }
            Object.assign(run, { state, message: message.replace(/\u00b7/g, ' ') });
        };
        for (const tab of this.embedded ? [] : context.pages()) {
            if (tab === page) continue;
            const url = new URL(tab.url());
            if (url.origin === 'https://compass.jinritemai.com' && url.pathname === '/screen/live/shop'
                && roomPattern.test(url.searchParams.get('live_room_id')) && ['#data', '#product'].includes(url.hash)) {
                await tab.close();
            }
        }
        page.once('close', closed);
        if (context.addInitScript) {
            if (!this.embedded) await context.addInitScript(markLoginWindow, shop || 'Chrome 0' + (1 + browsers.indexOf(run.id)));
            await context.addInitScript(watchNoticeOverlays);
        }
        const options = { signal, onState, roomId: target };
        if (initialize) {
            onState('login');
            await (this.drivers.login || login)(page, options);
            signal.throwIfAborted();
        }
        onState('finding');
        if (initialize || !target) await page.goto(overview, navigation);
        if (initialize) {
            const select = this.drivers.selectShop || require('./live-compass').selectShop;
            const verified = await select(page, shop, options);
            if (shop && shop !== verified) throw new Error('当前店铺与指定店铺不一致');
            if (run.initializing) {
                onState('initialized');
                await resume;
            }
        }
        signal.throwIfAborted();
        onState('finding');
        const discover = this.drivers.discoverRoom || require('./live-compass').discoverRoom;
        const found = target ? { roomId: target, shop } : await discover(page, shop, options);
        signal.throwIfAborted();
        if (shop && found.shop !== shop) throw new Error('当前店铺与指定店铺不一致');
        if (!roomPattern.test(found.roomId)) throw new Error('无法识别直播间');
        if (browsers.some(id => id !== run.id && (this.config.rooms[id] === found.roomId ||
            (this.runs.get(id)?.roomId === found.roomId && !this.runs.get(id).signal.aborted)))) {
            throw new Error('直播间重复，请检查店铺');
        }
        run.roomId = found.roomId;
        run.verifiedShop = found.shop;
        onState('loading');
        const pages = [{ page, role: 'metrics' }];
        if (run.products) {
            const products = await context.newPage();
            products.once('close', closed);
            pages.push({ page: products, role: 'products' });
        }
        await Promise.all(pages.map(item => this.monitorPage(run, item, onState)));
        signal.throwIfAborted();
        onState('ready');
        run.timer = setInterval(() => {
            for (const item of pages) {
                if (item.refreshing) continue;
                if (Date.now() - item.lastSample > 120000) {
                    item.refreshing = true;
                    this.recover(run, item, onState).catch(error => this.fail(run, error)).finally(() => {
                        item.refreshing = false;
                        if (!pages.some(other => other.refreshing)) onState('ready');
                    });
                }
            }
        }, 5000);
        run.timer.unref();
    }

    async recover(run, item, onState) {
        const { page, role, capture } = item;
        const url = new URL(page.url());
        if (url.origin !== 'https://compass.jinritemai.com' || url.pathname !== '/screen/live/shop'
            || url.searchParams.get('live_room_id') !== run.roomId) throw new Error('大屏已切换，请重新启动');
        onState('loading', role === 'metrics' ? '正在恢复直播数据' : '正在恢复商品数据');
        await page.reload(navigation);
        run.signal.throwIfAborted();
        const configure = this.drivers.configurePage || require('./live-compass').configurePage;
        await configure(page, role, { signal: run.signal, ready: () => capture.ready() });
    }

    async monitorPage(run, item, onState) {
        const { role, page } = item;
        const { roomId, signal, verifiedShop: shop } = run;
        signal.throwIfAborted();
        const listen = this.drivers.listenLiveData || require('./live-data').listenLiveData;
        const capture = listen(page, {
            role, roomId, shop,
            onError: message => this.fail(run, new Error(message)),
            onEvent: event => {
                if (signal.aborted || !this.matches(run.id, run) || event.roomId !== roomId ||
                    (role === 'products') !== (event.eventType === 'PRODUCT_LIST')) return;
                if (!run.verifiedShop && typeof event.shopName === 'string') run.observedShop ||= event.shopName.trim();
                if (event.eventType === 'CORE_METRICS' || event.eventType === 'PRODUCT_LIST') item.lastSample = Date.now();
                this.emit(event);
            }
        });
        run.captures.push(capture);
        item.capture = capture;
        const url = 'https://compass.jinritemai.com/screen/live/shop?live_room_id=' + roomId;
        await page.goto(url + (role === 'products' ? '#product' : '#data'), navigation);
        signal.throwIfAborted();
        onState(role);
        const configure = this.drivers.configurePage || require('./live-compass').configurePage;
        await configure(page, role, { signal, ready: () => capture.ready() });
        item.lastSample ??= Date.now();
    }
}

module.exports = { ManagedLive };
