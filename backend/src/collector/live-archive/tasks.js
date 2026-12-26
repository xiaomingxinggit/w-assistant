const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Busy } = require('../browser-operations');
const { createCollectionStatus } = require('../collection-status');
const { launchChrome } = require('../live-chrome');
const { selectShop } = require('../live-compass');
const { watchNoticeOverlays } = require('../notice-overlays');
const { ReportError } = require('../qianchuan-browser/network');
const { shops } = require('../qianchuan-browser/shop');
const { reader, collectReports } = require('./collect');
const { dates, plan, origin } = require('./report');
const { bindingPath, belongsTo, links, receiver, syncArchive } = require('./feishu');
const { root, read, save, locked } = require('./store');

const clean = message => String(message || '').replaceAll('\u00b7', ' ').slice(0, 240);
const active = state => state === 'running' || state === 'stopping';
const idle = () => ({ state: 'idle', id: '', job: null, items: [], message: '' });

function errorText(error) {
    if (error instanceof ReportError) return clean(error.message);
    if (/^请关闭该店旧的 Chrome 窗口|^指定店铺|^切换店铺|^未找到当前店铺|^当前店铺|^罗盘页面已关闭/.test(error?.message)) {
        return clean(error.message);
    }
    return '同步中断，请检查罗盘登录和本机存储后继续。';
}

async function openShop({ shop, profile, index, signal, progress, overlay, embedded }) {
    const args = ['--window-size=1360,890', '--window-position=' + (index * 54) + ',' + (index * 40)];
    const session = embedded ? await embedded.open(shop, signal, { collection: true }) : await launchChrome(profile, { args, signal });
    const cancel = () => { void session.close().catch(() => {}); };
    if (!embedded) signal.addEventListener('abort', cancel, { once: true });
    async function close() {
        signal.removeEventListener('abort', cancel);
        await session.close();
    }
    try {
        signal.throwIfAborted();
        const { context } = session;
        const page = session.page || context.pages().find(p => p.url() === 'about:blank') || await context.newPage();
        let waiting = false;
        const verification = needed => {
            if (waiting === needed || signal.aborted) return;
            waiting = needed;
            if (embedded) {
                if (needed) session.show(page);
                else session.resume();
            } else if (needed) void page.bringToFront().catch(() => {});
        };
        overlay.attach(page);
        await page.addInitScript(watchNoticeOverlays);
        await page.goto(origin + '/shop/live-overview', { waitUntil: 'domcontentloaded', timeout: 45000 });
        const selected = await selectShop(page, shop, { signal, onState: (state, message) => {
            progress(message, { waitingForVerification: state === 'login' });
            verification(state === 'login');
        } });
        if (selected !== shop) throw new ReportError('罗盘当前店铺不一致。');
        verification(false);
        progress('已核对罗盘店铺', { waitingForVerification: false });
        return { page, close, verification };
    } catch (error) {
        await close();
        throw error;
    }
}

async function collect(ctx) {
    return collectReports({ ...ctx, read: reader(ctx) });
}

class LiveArchive {
    constructor({ settings, browser, liveMonitor, fetchImpl, drivers = {} }) {
        this.settings = settings;
        this.browser = browser;
        this.liveMonitor = liveMonitor;
        this.fetchImpl = fetchImpl;
        this.drivers = drivers;
        this.file = path.join(root(settings), 'task.json');
        this.lock = this.file + '.lock';
        this.status = idle();
    }

    async saved() {
        if (this.operation) return this.status;
        const job = await read(this.file);
        if (!job) return idle();
        if (!/^[a-f\d-]{36}$/.test(job.id) || !Array.isArray(job.items)) throw new ReportError('请检查本机直播大屏任务记录。');
        if (active(job.state)) {
            const lock = await fs.readFile(this.lock, 'utf8').catch(() => '');
            const pid = Number(lock.split(':')[0]);
            if (pid > 0 && pid !== process.pid) {
                try {
                    process.kill(pid, 0);
                    return { ...job, remote: true };
                } catch {}
            }
            job.state = 'stopped';
            job.message = '上次同步未完成，可继续';
            for (const item of job.items) {
                if (active(item.state)) Object.assign(item, { state: 'stopped', message: '已中断', waitingForVerification: false });
            }
        }
        return job;
    }

    async view() {
        const current = structuredClone(await this.saved());
        const { appId } = await this.settings.read();
        const owner = await receiver(this.settings, appId, false);
        const destinations = {};
        for (const shop of owner ? shops : []) {
            const binding = await read(bindingPath(this.settings, shop));
            if (binding?.ready && belongsTo(binding, owner, shop)) destinations[shop] = links(binding);
        }
        return { ...current, destinations, shops,
            waitingForVerification: current.state === 'running' && current.items.some(i => i.waitingForVerification) };
    }

    start(input) { return this.launch(plan(input)); }

    async resume(id) {
        const previous = await this.saved();
        if (!id || id !== previous.id || !['stopped', 'failed'].includes(previous.state)) throw new Busy('任务已变化，请刷新状态。');
        return this.launch(plan(previous.job), previous);
    }

    async stop(id) {
        if (!id || this.status.id !== id || this.status.state !== 'running') throw new Busy('任务已变化，请刷新状态。');
        this.status.state = 'stopping';
        this.status.message = '正在停止同步';
        this.controller.abort();
        return this.view();
    }

    async launch(job, previous) {
        this.browser.assertFree();
        const { appId, hasAppSecret } = await this.settings.read();
        if (!hasAppSecret) throw new ReportError('请在飞书设置中配置应用凭证。');
        await receiver(this.settings, appId);
        const monitor = this.liveMonitor.view();
        const items = job.shops.map(shop => {
            const done = previous?.items.find(i => i.shop === shop && i.state === 'completed');
            if (done) return done;
            if (Object.entries(monitor.sessions).some(([key, entry]) => entry.state !== 'idle' && monitor.config?.shops?.[key] === shop)) {
                return { shop, state: 'failed', sessions: 0, products: 0, message: '直播监控正在使用该店，请结束监控后继续。' };
            }
            return { shop, state: 'running', phase: 'opening', sessions: 0, products: 0, message: '准备打开罗盘' };
        });
        if (!items.some(item => item.state === 'running')) throw new Busy('直播监控正在使用所选店铺，请先结束监控。');
        this.browser.assertFree();
        const id = previous?.id || randomUUID();
        const status = { id, job, items, state: 'running', message: '正在同步' };
        const ready = Promise.withResolvers();
        const reserved = this.liveMonitor.archiveShops;
        const running = items.filter(item => item.state === 'running');
        for (const { shop } of running) reserved?.add(shop);
        this.controller = new AbortController();
        this.operation = this.browser.run(this.controller, signal => locked(this.lock, async () => {
            signal.throwIfAborted();
            if (previous) {
                const latest = await read(this.file);
                if (latest?.id !== id || latest.state === 'completed' || latest.finishedAt !== previous.finishedAt) {
                    throw new Busy('任务已变化，请刷新状态。');
                }
            }
            let pending = Promise.resolve();
            const persist = () => {
                const snapshot = structuredClone(status);
                pending = pending.then(() => save(this.file, snapshot));
                pending.catch(() => {});
                return pending;
            };
            await persist();
            this.status = status;
            ready.resolve();
            const days = dates(job);
            await Promise.all(items.map(async (item, index) => {
                if (item.state !== 'running') return;
                try {
                    await this.one({ item, index, id, days, signal, persist });
                    item.state = 'completed';
                    item.message = '核对完成';
                } catch (error) {
                    item.state = signal.aborted ? 'stopped' : 'failed';
                    item.message = signal.aborted ? '已停止' : errorText(error);
                } finally {
                    reserved?.delete(item.shop);
                    item.waitingForVerification = false;
                    persist();
                }
            }));
            status.state = items.every(item => item.state === 'completed') ? 'completed' : signal.aborted ? 'stopped' : 'failed';
            status.message = status.state === 'completed' ? '同步完成' : signal.aborted ? '已停止' : '部分同步未完成';
            status.finishedAt = new Date().toISOString();
            await persist();
        })).catch(error => {
            if (this.status !== status) {
                ready.reject(error instanceof ReportError ? error : new ReportError('无法启动任务，请检查本机归档目录。'));
                return;
            }
            status.state = this.controller.signal.aborted ? 'stopped' : 'failed';
            status.message = this.controller.signal.aborted ? '已停止' : errorText(error);
            for (const item of items) if (item.state === 'running') {
                Object.assign(item, { state: status.state, message: status.message, waitingForVerification: false });
            }
        }).finally(() => {
            for (const { shop } of running) reserved?.delete(shop);
            this.operation = null;
            this.controller = null;
        });
        await ready.promise;
        return this.view();
    }

    async one({ item, index, id, days, signal, persist }) {
        const { shop } = item;
        const overlay = createCollectionStatus();
        let session;
        const progress = (message, patch = {}) => {
            if (signal.aborted) return;
            const changed = ['phase', 'checkedDays', 'sessions', 'waitingForVerification'].some(key => key in patch && item[key] !== patch[key]);
            Object.assign(item, patch, { message: clean(message) });
            overlay.update({ title: shop.replace(/^chikoku/, '') + '  直播大屏', message: item.message,
                state: item.waitingForVerification ? 'waiting' : 'running' });
            if (changed) persist();
        };
        const roomPath = room => path.join(root(this.settings), 'rooms', shop, room + '.json');
        try {
            signal.throwIfAborted();
            const { root: profileRoot, embedded } = this.liveMonitor;
            if (!embedded && !profileRoot) throw new ReportError('请使用支持专用 Chrome 的本机总控。');
            progress('正在打开罗盘');
            session = await (this.drivers.open || openShop)({
                shop, signal, progress, overlay, index, embedded, profile: embedded ? undefined : path.join(profileRoot, shop)
            });
            signal.throwIfAborted();
            const rows = await (this.drivers.collect || collect)({
                page: session.page, verification: session.verification, shop, days, signal, progress,
                previous: async room => {
                    const saved = await read(roomPath(room));
                    return saved?.id === id ? saved.row : null;
                },
                saveRoom: row => save(roomPath(row.summary.场次ID), { id, row })
            });
            signal.throwIfAborted();
            progress('正在准备飞书同步', { phase: 'syncing', sessions: rows.length, products: rows.reduce((a, v) => a + v.products.length, 0) });
            const result = await (this.drivers.sync || syncArchive)({
                settings: this.settings, shop, rows, signal, fetchImpl: this.fetchImpl, progress
            });
            Object.assign(item, { sessions: result.sessions, products: result.products, created: result.created, updated: result.updated });
        } finally {
            overlay.dispose();
            await session?.close();
        }
    }
}

module.exports = { LiveArchive };
