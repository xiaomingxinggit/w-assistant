const { BaseWindow, session, WebContentsView } = require('electron');
const path = require('node:path');
const { once } = require('node:events');
const { PageTransport } = require('./transport');
const { OverlayArchive } = require('./overlays');
const { useTaskPointer } = require('./task-pointer');
const { sites, accepts, allowRequest, displayUrl, publicUrl, allowPublicRequest } = require('./navigation');

const background = { x: 0, y: 0, width: 1440, height: 960 };

function protect(store, general = false) {
    store.setPermissionCheckHandler(() => false);
    store.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
    store.setDevicePermissionHandler(() => false);
    store.on('will-download', event => event.preventDefault());
    store.webRequest.onBeforeRequest(({ url, resourceType }, done) => {
        if (general) void allowPublicRequest(store, url, resourceType).then(ok => done({ cancel: !ok }));
        else done({ cancel: !allowRequest(url, resourceType) });
    });
    return store;
}

async function closeTab({ wc }) {
    if (wc.isDestroyed()) return;
    const closed = once(wc, 'destroyed');
    wc.close();
    await closed;
}

class EmbeddedBrowser {
    constructor({ directory, shops, notify = () => {}, onAddressFocus = () => {}, onNewTab = () => {} }) {
        this.directory = path.resolve(directory);
        this.overlays = new OverlayArchive(this.directory);
        this.profiles = new Set([...shops, 'shared', 'slot-1', 'slot-2', 'slot-3']);
        this.notify = notify;
        this.onAddressFocus = onAddressFocus;
        this.onNewTab = onNewTab;
        this.sessions = new Map();
        this.collections = new WeakSet();
        this.tabs = new Map();
        this.active = null;
        this.following = false;
        this.autoReveal = true;
    }

    session(profile) {
        if (this.closed || !this.profiles.has(profile) || !profile || /[\\/:]|\.\./.test(profile)) {
            throw new Error('请选择有效的店铺。');
        }
        if (!this.sessions.has(profile)) {
            this.sessions.set(profile, protect(session.fromPath(path.join(this.directory, profile))));
        }
        return this.sessions.get(profile);
    }

    groupTabs(group) {
        return [...this.tabs.values()].filter(tab => tab.group === group);
    }

    create(group, opener, options) {
        if (this.closed || group.ending || this.groupTabs(group).length >= 8) throw new Error('无法新建内置页面。');
        const store = group.general ?
            this.general ??= protect(session.fromPartition('w-assistant-browsing', { cache: false }), true) :
            this.session(group.profile);
        const webPreferences = {
            session: store, sandbox: true, contextIsolation: true, nodeIntegration: false,
            webSecurity: true, webviewTag: false, devTools: false, backgroundThrottling: false,
            ...(group.general ? {} : { preload: path.join(__dirname, 'preload.js') })
        };
        const view = new WebContentsView({ ...options, webPreferences: { ...options?.webPreferences, ...webPreferences } });
        // 未挂载的 WebContentsView 即使设置了 bounds，网页看到的视口仍为 0 × 0。
        this.backstage ??= new BaseWindow({ show: false, ...background });
        this.backstage.contentView.addChildView(view);
        view.setBounds(background);
        const wc = view.webContents;
        if (!group.general) this.overlays.bind(wc, group);
        const tab = { wc, id: wc.id, view, group, opener: opener?.id, captcha: false, reported: false, error: '',
            get waiting() { return this.captcha || this.reported; } };
        this.tabs.set(tab.id, tab);
        const changed = () => { if (!this.closed) this.notify(false); };
        const allowed = url => accepts(url, group.general);
        wc.setWindowOpenHandler(({ url }) => {
            if (!allowed(url) || this.closed || group.ending || this.groupTabs(group).length >= 8) return { action: 'deny' };
            return { action: 'allow', outlivesOpener: !group.general, overrideBrowserWindowOptions: { show: false, webPreferences },
                createWindow: child => this.create(group, tab, child).wc };
        });
        wc.on('will-navigate', (event, url) => { if (!allowed(url)) event.preventDefault(); });
        wc.on('will-redirect', (event, url, _inPlace, main) => {
            if (main ? !allowed(url) : !allowRequest(url, 'subFrame')) event.preventDefault();
        });
        wc.on('will-frame-navigate', event => {
            if (!allowRequest(event.url, 'subFrame')) event.preventDefault();
        });
        wc.on('will-attach-webview', event => event.preventDefault());
        wc.on('page-title-updated', changed);
        wc.on('did-start-loading', () => { tab.error = ''; changed(); });
        wc.on('did-stop-loading', changed);
        wc.on('did-navigate', () => { this.verification(tab, 'captcha', false); changed(); });
        wc.on('did-navigate-in-page', changed);
        wc.on('did-fail-load', (_event, code, _description, _url, main) => {
            if (main && code !== -3) {
                tab.error = '页面加载失败，请检查网络或重新打开。';
                changed();
            }
        });
        wc.on('render-process-gone', () => { tab.error = '页面已中断，请重新打开。'; changed(); });
        wc.ipc.on('browser:verification', (event, visible) => {
            if (event.senderFrame === wc.mainFrame && typeof visible === 'boolean' && !group.general && allowed(wc.getURL())) {
                this.verification(tab, 'captcha', visible);
            }
        });
        wc.on('before-input-event', (event, input) => {
            if (input.type !== 'keyDown' || !this.panel || this.visible !== tab) return;
            const key = input.key.toLowerCase();
            if (key === 'f6' || ((input.control || input.meta) && !input.shift && !input.alt && ['l', 't'].includes(key))) {
                event.preventDefault();
                if (input.isAutoRepeat) return;
                this.panel.window.webContents.focus();
                if (key === 't') this.onNewTab();
                else this.onAddressFocus();
            }
        });
        wc.once('destroyed', () => {
            this.tabs.delete(tab.id);
            if (!this.backstage.isDestroyed()) this.backstage.contentView.removeChildView(view);
            if (this.active === tab.id) {
                const next = (this.following && this.taskTab()) || (!group.ending && this.groupTabs(group).at(-1)) ||
                    [...this.tabs.values()].reverse().find(t => !t.group.ending);
                this.active = next?.id ?? null;
                this.present();
            }
            changed();
        });
        if (opener) {
            if (group.transport) void group.transport.attach(wc, opener.wc).catch(() => {
                if (!wc.isDestroyed()) wc.close();
            });
            if (this.active === opener.id && (group.source === 'manual' || opener.waiting)) this.select(tab);
            else {
                group.current = tab.id;
                if (this.following) this.follow();
            }
        }
        changed();
        return tab;
    }

    select(tab, reveal = false) {
        this.active = tab?.id ?? null;
        this.present();
        if (!this.closed) this.notify(reveal);
    }

    verification(tab, key, value) {
        if (this.closed || tab.group.ending || tab[key] === value) return;
        const previous = tab.waiting;
        tab[key] = value;
        if (tab.waiting === previous) return;
        if (tab.group.source === 'manual') return this.notify(false);
        tab.group.transport?.pausePointer(tab.wc, tab.waiting);
        if (this.autoReveal && tab.waiting && (this.active === tab.id || !this.tabs.get(this.active)?.waiting)) {
            this.following = true;
            this.select(tab, true);
        } else this.follow();
    }

    taskTab() {
        const current = this.tabs.get(this.active);
        const tasks = [...this.tabs.values()].filter(t => t.group.source === 'task' && !t.group.ending);
        return tasks.find(t => t.waiting && t === current) ?? tasks.find(t => t.waiting) ??
            tasks.find(t => t.group === current?.group && t.id === t.group.current) ??
            tasks.filter(t => t.id === t.group.current).at(-1) ?? tasks.at(-1);
    }

    follow() {
        const tab = this.following && this.taskTab();
        if (tab) this.select(tab);
        else this.notify(false);
    }

    present() {
        const { window, bounds } = this.panel ?? {};
        const next = window && !window.isDestroyed() && !this.closed ? this.tabs.get(this.active) : undefined;
        const previous = this.visible;
        if (previous && (previous !== next || this.host !== window)) {
            if (!this.host.isDestroyed()) this.host.contentView.removeChildView(previous.view);
            if (!previous.wc.isDestroyed() && !this.backstage.isDestroyed()) {
                this.backstage.contentView.addChildView(previous.view);
                previous.view.setBounds(background);
            }
            this.visible = null;
        }
        if (!next) return;
        if (this.visible !== next) {
            this.backstage.contentView.removeChildView(next.view);
            window.contentView.addChildView(next.view);
            this.host = window;
            this.visible = next;
        }
        next.view.setBounds(bounds);
    }

    place(window, bounds) {
        if (!bounds || this.closed) this.panel = null;
        else {
            const [width, height] = window.getContentSize();
            if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) throw new Error('页面显示范围无效。');
            const scale = window.webContents.getZoomFactor();
            const x = Math.max(0, Math.round(bounds.x * scale)), y = Math.max(48, Math.round(bounds.y * scale));
            this.panel = { window, bounds: { x, y,
                width: Math.max(1, Math.min(width - x, Math.round(bounds.width * scale))),
                height: Math.max(1, Math.min(height - y, Math.round(bounds.height * scale))) } };
        }
        this.present();
    }

    state() {
        const tabs = [...this.tabs.values()].filter(t => !t.wc.isDestroyed()).map(({ id, wc, group, waiting, error }) => {
            const url = displayUrl(wc.getURL());
            return { id, profile: group.profile, source: group.source, general: !!group.general, zoom: wc.getZoomFactor(),
                title: wc.getTitle().replace(/\u00b7/g, ' ').replace(/(https?:\/\/[^?#\s]+)[?#]\S*/gi, '$1').slice(0, 140),
                url, host: url ? new URL(url).hostname : '', waiting, error, loading: wc.isLoadingMainFrame(),
                back: wc.navigationHistory.canGoBack(), forward: wc.navigationHistory.canGoForward() };
        });
        return { active: this.active, following: this.following, autoReveal: this.autoReveal, tabs };
    }

    command(request) {
        if (this.closed) throw new Error('内置浏览器已关闭。');
        const { type, id, profile, site, factor } = request ?? {};
        const tab = this.tabs.get(id);
        if (type === 'open') {
            if (typeof site !== 'string' || !Object.hasOwn(sites, site)) throw new Error('请选择有效的店铺入口。');
            let manual = [...this.tabs.values()].find(t => !t.opener && t.group.profile === profile && t.group.site === site);
            if (!manual) {
                manual = this.create({ profile, source: 'manual', site });
                void manual.wc.loadURL(sites[site]).catch(() => {});
            }
            this.following = false;
            this.select(manual);
        } else if (type === 'navigate') {
            const url = publicUrl(request.url, true);
            if (!url) throw new Error('请输入公网 HTTPS 网址。');
            if (id !== undefined && !tab) throw new Error('此页面已关闭。');
            const next = tab?.group.general ? tab : this.create({ profile: '独立浏览', source: 'manual', general: true });
            this.following = false;
            void next.wc.loadURL(url.href).catch(() => {});
            this.select(next);
        } else if (type === 'autoReveal') {
            if (typeof request.enabled !== 'boolean') throw new Error('无效的自动显示设置。');
            this.autoReveal = request.enabled;
            if (!this.autoReveal) this.following = false;
            this.notify(false);
        } else if (type === 'follow') {
            this.following = true;
            if (tab?.group.source === 'task') this.active = tab.id;
            this.follow();
        } else if (type === 'overview') {
            this.following = false;
            this.select(null);
        } else if (!tab) throw new Error('此页面已关闭。');
        else if (type === 'select') {
            this.following = tab.waiting && tab.group.source === 'task';
            this.select(tab);
        } else if (type === 'focus' && this.visible === tab) tab.wc.focus();
        else if (tab.group.source !== 'manual') throw new Error('请先停止该页面的采集。');
        else if (type === 'close') tab.wc.close();
        else if (type === 'reload') tab.wc.reload();
        else if (type === 'back') tab.wc.navigationHistory.goBack();
        else if (type === 'forward') tab.wc.navigationHistory.goForward();
        else if (type === 'zoom') {
            if (!Number.isFinite(factor) || factor < 0.5 || factor > 1.5) throw new Error('缩放比例应为 50% 至 150%。');
            tab.wc.setZoomFactor(factor);
            this.notify(false);
        } else throw new Error('无法执行该页面操作。');
        return this.state();
    }

    async open(profile, signal, { collection = false } = {}) {
        signal?.throwIfAborted();
        const group = { profile, source: 'task' };
        const root = this.create(group);
        group.current = root.id;
        const first = collection && signal && !this.collections.has(signal);
        if (first) this.collections.add(signal);
        if (first && this.autoReveal) {
            this.following = true;
            const current = this.taskTab();
            this.select(current?.waiting ? current : root, true);
        } else this.follow();
        let browser, closing;
        const close = options => closing ??= (async () => {
            group.ending = true;
            signal?.removeEventListener('abort', close);
            try { await browser?.close(); }
            finally {
                group.transport?.close();
                const active = this.visible;
                const keep = options?.keepPlan === true && collection && !signal?.aborted && !this.closed &&
                    active?.group === group && !active.waiting && !active.wc.isDestroyed() &&
                    /^https:\/\/qianchuan\.jinritemai\.com\/(?:overall-prom(?:\/detail)?|uni-prom\/(?:overall|detail))\/?$/.test(displayUrl(active.wc.getURL()));
                await Promise.all(this.groupTabs(group).filter(tab => !keep || tab !== active).map(closeTab));
                if (keep) {
                    if (!active.wc.isDestroyed()) {
                        await active.wc.executeJavaScriptInIsolatedWorld(1002, [{
                            code: 'document.querySelector("#w-assistant-collection-status[data-owner=browser]")?.remove()'
                        }]).catch(() => {});
                    }
                    Object.assign(group, { source: 'manual', ending: false, close: null, transport: null });
                    this.notify(false);
                }
            }
        })();
        group.close = close;
        signal?.addEventListener('abort', close, { once: true });
        try {
            await root.wc.loadURL('about:blank');
            signal?.throwIfAborted();
            group.transport = new PageTransport(root.wc, async () => {
                const tab = this.create(group);
                await tab.wc.loadURL('about:blank');
                return tab.wc;
            });
            const { chromium } = require('playwright-core');
            browser = await chromium.connectOverCDP(group.transport, { noDefaults: true, timeout: 15000 });
            signal?.throwIfAborted();
            const context = browser.contexts()[0], page = context?.pages()[0];
            if (!page) throw new Error('内置浏览器未就绪，请重试。');
            // 内置页面仅由隔离 preload 清理公告，避免 Web 采集脚本绕过样本写入。
            await context.addInitScript(() => { window[Symbol.for('w-assistant.notice-overlays')] = true; });
            await context.addInitScript(useTaskPointer);
            signal?.throwIfAborted();
            const locate = current => {
                if (this.closed || group.ending || current?.isClosed()) return;
                const tabs = this.groupTabs(group);
                if (current === page) return this.tabs.get(root.id);
                return tabs.reverse().find(t => t.wc.getURL() === current?.url()) ?? tabs[0];
            };
            const focus = current => {
                const tab = locate(current);
                if (!tab) return;
                group.current = tab.id;
                this.following = true;
                this.select(tab, true);
            };
            const show = current => {
                const tab = this.groupTabs(group).find(t => t.captcha) ?? locate(current);
                if (tab) this.verification(tab, 'reported', true);
            };
            const resume = () => {
                for (const tab of this.groupTabs(group)) this.verification(tab, 'reported', false);
            };
            return { browser, context, page, show, resume, focus, close };
        } catch (error) {
            await close();
            signal?.throwIfAborted();
            throw error;
        }
    }

    async close() {
        this.closed = true;
        this.present();
        const groups = new Set([...this.tabs.values()].map(tab => tab.group));
        await Promise.all([...groups].map(group => group.close?.()));
        await Promise.all([...this.tabs.values()].map(closeTab));
        if (this.backstage && !this.backstage.isDestroyed()) this.backstage.destroy();
        await this.overlays.pending;
        for (const store of this.sessions.values()) {
            store.flushStorageData();
            await store.cookies.flushStore();
        }
    }
}

module.exports = { EmbeddedBrowser };
