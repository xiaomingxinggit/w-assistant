const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseSnapshot, parseLivePerformance, isDate, isLivePerformanceRange } = require('../qianchuan');
const { Busy } = require('../browser-operations');
const { syncRoster, readSavedRoster } = require('../dingtalk-roster');
const { createCollectionStatus } = require('../collection-status');
const { createCollectionLog, watchSession } = require('./collection-log');
const { shops, openShops } = require('./shop');
const { enterFromDoudian, prepareReportPage } = require('./entry');
const { ReportError } = require('./network');

const collect = {
    materials: ctx => require('./materials').collectMaterials(ctx),
    products: ctx => require('./plans').collectProducts(ctx),
    performance: ctx => require('./live').collectPerformance(ctx)
};
const stageNames = { materials: '推商品素材', products: '乘方计划', performance: '直播业绩' };

function parameters(input) {
    const { type, startDate, endDate, date, concurrency, audienceScope } = input;
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    if (type === 'performance' && Object.keys(input).length === 3) {
        if (!isLivePerformanceRange(startDate, endDate) || endDate > today) {
            throw new ReportError('业绩区间最多 32 天，结束日期不能晚于今天');
        }
        return { type, startDate, endDate, date: startDate };
    }
    if (type !== 'products' || Object.keys(input).length !== 6 ||
        !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10 || !['groups', 'full'].includes(audienceScope)) {
        throw new ReportError('请检查采集参数');
    }
    if (![startDate, endDate, date].every(isDate) || startDate > endDate || endDate > date || date > today) {
        throw new ReportError('请检查采集区间和归档日期');
    }
    return { type, startDate, endDate, date, concurrency, audienceScope };
}

function report(snapshot) {
    return snapshot.kind === 'performance'
        ? { ...parseLivePerformance(snapshot), kind: 'performance' } : parseSnapshot(snapshot);
}

function restore(file) {
    if (!fs.existsSync(file)) return null;
    try {
        const item = JSON.parse(fs.readFileSync(file, 'utf8'));
        const { job, order, index, id, pending, saved, plansFirst, account, retry } = item;
        const input = { ...job };
        if (input.type === 'performance') delete input.date;
        const params = parameters(input);
        if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) ||
            !Array.isArray(order) || (order.length && (order.length !== shops.length || shops.some(name => !order.includes(name)))) ||
            !Number.isInteger(index) || index < 0 || index > order.length || !Array.isArray(saved) || !Array.isArray(retry)) return null;
        const check = raw => {
            const entry = report(raw);
            if (!shops.includes(entry.shop) || entry.date !== params.date ||
                (params.type === 'performance') !== (entry.kind === 'performance')) throw new Error();
            return entry;
        };
        return {
            job: params, id, index, order, account, plansFirst, saved, retry: retry.map(check),
            roster: params.type === 'performance' && ['pending', 'synced', 'manual'].includes(item.roster) ? item.roster : undefined,
            rosterHash: /^[0-9a-f]{64}$/.test(item.rosterHash) ? item.rosterHash : undefined,
            warnings: Array.isArray(item.warnings) ? item.warnings.slice(-10).map(display) : [],
            pending: Object.fromEntries(Object.values(pending).map(raw => {
                const entry = check(raw);
                if (entry.shop !== order[index]) throw new Error();
                return [entry.kind, entry];
            }))
        };
    } catch { return null; }
}

function display(value) {
    return String(value).replace(/\u00b7/g, ' ').slice(0, 240);
}

class CollectionTasks {
    constructor(store, browser, overrides = {}) {
        this.store = store;
        this.browser = browser;
        this.drivers = { ...collect, openShops, ...overrides };
        this.file = path.join(store.dataDir, 'qianchuan-task.json');
        this.task = restore(this.file);
        if (this.task) this.log = createCollectionLog(store.dataDir, this.task);
        this.state = this.task ? 'paused' : 'idle';
        this.message = this.task ? '上次采集未完成，可继续采集' : '';
        this.warnings = this.task?.warnings || [];
        this.revision = 0;
    }

    view() {
        const { id = '', job = null, order = [], index = 0 } = this.task || {};
        const shopIndex = Math.min(index, shops.length - 1);
        return {
            id, state: this.state, job, shop: order[shopIndex] || '', shopIndex, total: shops.length,
            waitingForVerification: this.state === 'running' && this.waitingForVerification,
            message: this.message, revision: this.revision, warnings: [...this.warnings], roster: this.task?.roster,
            rosterVersion: this.task?.roster === 'synced' ? this.task.rosterHash : undefined
        };
    }

    checkpoint() {
        const tmp = this.file + '.tmp';
        try {
            fs.writeFileSync(tmp, JSON.stringify({ ...this.task, warnings: this.warnings }), { mode: 0o600 });
            fs.renameSync(tmp, this.file);
        } catch {
            fs.rmSync(tmp, { force: true });
            throw new ReportError('千川采集进度保存失败，请检查本地存储空间');
        }
    }

    start(input) {
        this.browser.assertFree();
        if (this.state === 'paused') throw new Busy('请继续或停止上次任务');
        const job = parameters(input);
        this.task = { id: randomUUID(), job, order: [], index: 0, pending: {}, saved: [], retry: [] };
        if (job.type === 'performance' && this.drivers.downloadRoster) this.task.roster = 'pending';
        this.warnings = [];
        return this.run('start');
    }

    resume(id, manualRoster = false) {
        this.browser.assertFree();
        if (id !== this.task?.id || this.state !== 'paused') throw new Busy('任务已变化，请刷新状态');
        if (manualRoster) {
            if (this.task.roster !== 'pending') throw new ReportError('当前任务无需补充排班表');
            this.task.roster = 'manual';
        }
        return this.run('resume');
    }

    stop(id) {
        if (id !== this.task?.id || !['paused', 'running'].includes(this.state)) throw new Busy('任务已变化，请刷新状态');
        this.state = this.state === 'paused' ? 'stopped' : 'stopping';
        this.message = this.state === 'stopped' ? '采集已停止' : '正在停止采集';
        this.log(this.state);
        this.task.pending = {};
        this.task.retry = [];
        if (this.state === 'stopping') this.controller.abort();
        fs.rmSync(this.file, { force: true });
        return this.view();
    }

    clearProducts() {
        if (this.task?.job.type === 'products' && ['running', 'paused'].includes(this.state)) this.stop(this.task.id);
    }

    run(event) {
        const { startDate, endDate, concurrency, audienceScope } = this.task.job;
        const log = this.log = createCollectionLog(this.store.dataDir, this.task);
        const startedAt = Date.now();
        log(event, { startDate, endDate, concurrency, audienceScope });
        this.checkpoint();
        this.state = 'running';
        this.waitingForVerification = false;
        this.message = this.task.roster === 'pending' ? '正在打开钉钉' : '正在准备采集';
        this.controller = new AbortController();
        const { signal } = this.controller;
        const revision = this.store.qianchuan.clearRevision;
        const ensureActive = () => {
            signal.throwIfAborted();
            if (this.task.job.type === 'products' && revision !== this.store.qianchuan.clearRevision) this.stop(this.task.id);
            signal.throwIfAborted();
        };
        this.browser.run(this.controller, () => this.execute(signal, ensureActive)).then(() => {
            ensureActive();
            fs.rmSync(this.file, { force: true });
            this.state = 'completed';
            this.message = this.warnings.length ? '三店采集完成，部分数据需检查' : '三店采集完成';
            log('completed', { durationMs: Date.now() - startedAt, message: this.message });
        }).catch(error => {
            if (this.state === 'stopping') {
                this.state = 'stopped';
                this.message = '采集已停止';
            } else {
                this.state = 'paused';
                this.message = error instanceof ReportError ? display(error.message) : '采集暂停，请检查千川页面、登录和网络后继续';
            }
            log(this.state, { durationMs: Date.now() - startedAt, message: this.message });
        });
        return this.view();
    }

    save(snapshot) {
        if (snapshot.kind === 'performance') {
            const { kind, ...live } = snapshot;
            if (this.store.livePerformance.save(live).outcome === 'stale') this.warn(snapshot.shop + ' 已保留较新的业绩归档');
        } else {
            const saved = this.store.qianchuan.save(snapshot);
            if (!saved && snapshot.kind !== 'associations') this.warn(snapshot.shop + ' 已保留较新的商品归档');
        }
        this.revision++;
    }

    warn(value) {
        const message = display(value);
        this.log('warning', { message });
        if (!this.warnings.includes(message)) this.warnings = [...this.warnings.slice(-9), message];
    }

    async execute(signal, ensureActive) {
        const task = this.task;
        const { job } = task;
        const overlay = createCollectionStatus();
        const name = job.type === 'performance' ? '直播业绩' : '千川商品';
        const log = this.log;
        const embedded = Boolean(this.browser.embedded);
        let session, browser, page, monitor;
        const progress = (message, waitingForVerification, target) => {
            if (signal.aborted || (this.waitingForVerification && waitingForVerification === undefined)) return;
            if (waitingForVerification) session?.show?.(target || page || session.page);
            if (waitingForVerification === false) session?.resume?.();
            this.waitingForVerification = waitingForVerification === true;
            this.message = display(message);
            log('progress', { message: this.message, waitingForVerification });
            const title = task.order[task.index] ? name + ' ' + (task.index + 1) + '/' + task.order.length + ' 店' : name;
            overlay.update({ title, message: this.message, state: this.waitingForVerification ? 'waiting' : 'running' });
        };
        const warn = message => { if (!signal.aborted) this.warn(message); };
        const withPage = async (step, operation) => {
            for (let retry = 0; ; retry++) {
                ensureActive();
                progress(step);
                try { return await operation(); }
                catch (error) {
                    ensureActive();
                    if (embedded) throw error;
                    if (session.recover && !session.page.isClosed() && /page\.goto|Target .*closed|Execution context was destroyed/.test(error.message)) {
                        await session.page.waitForEvent('close', { timeout: 800 }).catch(() => {});
                    }
                    if (!session.page.isClosed?.() || !session.recover) throw error;
                    if (retry >= 2) throw new ReportError('千川标签页连接反复断开，请检查 Chrome 扩展后继续');
                    progress('正在等待 Chrome 重新连接千川标签页', false);
                    await session.recover();
                    page = session.page;
                    monitor.watch(session.page, 'qianchuan');
                    progress('正在重新核对千川账户');
                    overlay.attach(session.page);
                    await browser?.reattach(session.page);
                }
            }
        };
        const open = async shop => {
            if (browser) return browser;
            session = await this.browser.open(signal, progress, shop);
            monitor = watchSession(log, signal);
            ensureActive();
            monitor.watch(session.page, 'doudian');
            overlay.attach(session.page);
            if (embedded) {
                page = await enterFromDoudian(session.page, signal, progress, shop);
                await prepareReportPage(page);
            } else {
                await session.enter(progress);
                page = session.page;
            }
            ensureActive();
            monitor.watch(page, 'qianchuan');
            overlay.attach(page);
            browser = await withPage('正在核对千川账户', () => this.drivers.openShops(page, job.type, signal, progress, shop));
            ensureActive();
            return browser;
        };
        const close = async outcome => {
            if (!session) return;
            const keepPlan = embedded && outcome === 'completed' && browser?.needsRestore === false;
            if (embedded && browser && !signal.aborted) {
                try { await browser.restore(); }
                catch { warn('未能恢复原店铺，请检查千川当前账户'); }
            }
            monitor.closing(signal.aborted ? 'aborted' : outcome);
            try { await session.close(keepPlan ? { keepPlan } : undefined); }
            finally {
                monitor.dispose();
                session = browser = page = null;
            }
        };
        let outcome = 'error';
        try {
            if (task.roster === 'synced') {
                const saved = await readSavedRoster(this.store.dataDir).catch(() => null);
                ensureActive();
                if (!saved || saved.hash !== task.rosterHash) {
                    task.roster = 'pending';
                    delete task.rosterHash;
                    this.checkpoint();
                }
            }
            if (task.roster === 'pending') {
                progress('正在打开钉钉');
                const result = await syncRoster({
                    dataDir: this.store.dataDir, download: this.drivers.downloadRoster, signal, progress, job
                });
                ensureActive();
                task.roster = 'synced';
                task.rosterHash = result.hash;
                this.checkpoint();
                progress(result.sameContent ? '排班表与上次一致' : '已同步钉钉排班表');
                this.drivers.onRoster?.(result.roster);
            }
            ensureActive();
            if (!task.order.length) {
                const { order, plansFirst } = embedded ? { order: [...shops], plansFirst: false } : await open();
                task.order = order;
                task.plansFirst = plansFirst;
                this.checkpoint();
            }
            while (task.index < task.order.length) {
                ensureActive();
                const shop = task.order[task.index];
                const stages = job.type === 'performance' ? ['performance'] :
                    task.plansFirst ? ['products', 'materials'] : ['materials', 'products'];
                const missing = stages.filter(stage => !task.pending[stage]);
                if (missing.length) {
                    await open(embedded ? shop : undefined);
                    const identity = await withPage('正在核对 ' + shop, () => browser.select(shop));
                    ensureActive();
                    if (task.account && task.account !== identity.account) throw new ReportError('当前账户与暂存结果不匹配，请检查店铺');
                    task.account = identity.account;
                    for (const stage of missing) {
                        const stageState = {};
                        const shopNumber = task.index + 1;
                        const result = await withPage('正在采集' + stageNames[stage], () => this.drivers[stage]({
                            ...identity, page, job, shop, signal, progress, warn, stageState,
                            log: (event, fields) => log(event, { ...fields, stage: stageNames[stage], shopNumber }),
                            attachPage: overlay.attach
                        }));
                        ensureActive();
                        await identity.verify(page);
                        ensureActive();
                        const collectedAt = new Date().toISOString();
                        const batch = {};
                        for (const kind of stage === 'materials' ? ['materials', 'associations'] : [stage]) {
                            const data = result[kind];
                            if (kind !== 'associations' && (data?.startDate !== job.startDate || data?.endDate !== job.endDate)) {
                                throw new ReportError('报表区间与采集任务不一致');
                            }
                            batch[kind] = report({ shop, date: job.date, kind, data, collectedAt });
                        }
                        Object.assign(task.pending, batch);
                        this.checkpoint();
                    }
                    if (embedded) await close('completed');
                }
                for (const snapshot of Object.values(task.pending)) {
                    ensureActive();
                    if (task.saved.includes(snapshot.kind)) continue;
                    try { this.save(snapshot); }
                    catch {
                        if (snapshot.kind !== 'performance') throw new ReportError('商品归档失败，请检查存储空间后继续');
                        task.retry.push(snapshot);
                    }
                    task.saved.push(snapshot.kind);
                    this.checkpoint();
                }
                task.index++;
                task.pending = {};
                task.saved = [];
                task.account = null;
                this.checkpoint();
            }
            if (browser) {
                try { await browser.restore(); }
                catch { warn('未能恢复原店铺，请检查千川当前账户'); }
            }
            ensureActive();
            while (task.retry.length) {
                try { this.save(task.retry[0]); }
                catch { throw new ReportError('业绩明细已暂存，请检查存储空间后继续归档'); }
                task.retry.shift();
                this.checkpoint();
            }
            outcome = 'completed';
        } finally {
            overlay.dispose();
            await close(outcome);
        }
    }
}

module.exports = { CollectionTasks };
