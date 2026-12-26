const { randomUUID } = require('node:crypto');
const { Busy } = require('../browser-operations');
const { createCollectionStatus } = require('../collection-status');
const { ReportError } = require('../qianchuan-browser/network');
const { shops } = require('../qianchuan-browser/shop');
const { rankTarget, parseRanking } = require('./report');

class IndustryTasks {
    constructor(reports, browser, collect = context => require('./collect').collectRanking(context)) {
        this.reports = reports;
        this.browser = browser;
        this.collect = collect;
        this.status = { id: '', state: 'idle', job: null, message: '', reportId: '' };
    }

    view() {
        const { state, waitingForVerification } = this.status;
        return { ...this.status, waitingForVerification: state === 'running' && Boolean(waitingForVerification) };
    }

    start(input) {
        this.browser.assertFree();
        const { category, dateType, ...job } = rankTarget(input);
        this.status = {
            id: randomUUID(), state: 'running', job,
            message: '正在准备采集', reportId: ''
        };
        this.controller = new AbortController();
        void this.browser.run(this.controller, signal => this.execute(signal));
        return this.view();
    }

    stop(id) {
        if (this.status.id !== id || this.status.state !== 'running') throw new Busy('任务已变化，请刷新状态');
        this.status.state = 'stopping';
        this.status.message = '正在停止采集';
        this.controller.abort();
        return this.view();
    }

    async execute(signal) {
        const status = this.status;
        const overlay = createCollectionStatus();
        const { board, period } = status.job;
        const title = (board === '总榜' ? '商品总榜' : board ?? '商家榜') + ' ' + period;
        let session;
        const progress = (message, waitingForVerification, page) => {
            if (signal.aborted || (status.waitingForVerification && waitingForVerification === undefined)) return;
            if (waitingForVerification) session?.show?.(page || session.page);
            if (waitingForVerification === false) session?.resume?.();
            status.waitingForVerification = waitingForVerification === true;
            status.message = String(message).replaceAll('\u00b7', ' ').slice(0, 240);
            if (status.state === 'running') {
                overlay.update({ title, message: status.message, state: status.waitingForVerification ? 'waiting' : 'running' });
            }
        };
        try {
            const state = this.browser.embedded?.state?.();
            const active = state?.tabs.find(tab => tab.id === state.active)?.profile;
            const expectedShop = this.browser.embedded ? (shops.includes(active) ? active : shops[0]) : undefined;
            session = await this.browser.open(signal, progress, expectedShop);
            let target, data;
            try {
                signal.throwIfAborted();
                overlay.attach(session.page);
                // 手动配对可能跨过北京时间零点，进入罗盘时再确定整榜的统计区间。
                const { from, to, ...query } = status.job;
                target = rankTarget(query);
                status.job = { ...query, from: target.from, to: target.to };
                const onRange = ({ from, to }) => {
                    if (signal.aborted) return;
                    status.job = { ...query, from, to, requestedTo: target.to };
                };
                data = await this.collect({ page: session.page, target, signal, progress, onRange, expectedShop });
                if (expectedShop && data.shop !== expectedShop) throw new ReportError('罗盘店铺与当前店铺不符，请核对登录账号');
            } finally {
                overlay.dispose();
                await session.close();
            }
            signal.throwIfAborted();
            const { shop, columns, rows } = data;
            const { from, to } = status.job;
            const report = parseRanking({ ...target, from, to, shop, columns, rows, fetchedAt: new Date().toISOString() });
            try {
                status.reportId = this.reports.save(report);
            } catch {
                throw new ReportError('榜单保存失败，请检查本地存储空间');
            }
            status.state = 'completed';
            const latest = status.job.requestedTo ? '罗盘更新至 ' + to + '  ' : '';
            status.message = latest + '已采集 ' + report.rowCount + ' 条';
        } catch (error) {
            if (signal.aborted) {
                status.state = 'stopped';
                status.message = '采集已停止';
            } else {
                status.state = 'failed';
                progress(error instanceof ReportError ? error.message : '采集失败，请检查罗盘登录、页面和网络后重试', false);
            }
        }
    }
}

module.exports = { IndustryTasks };
