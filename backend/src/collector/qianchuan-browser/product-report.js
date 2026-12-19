const timers = require('node:timers/promises');
const { cleanBusinessData } = require('../qianchuan');
const { ReportError, observe } = require('./network');
const { isLogin } = require('./shop');
const { pointAt } = require('../automation-pointer');

// Only malformed or missing report data can be skipped on an auxiliary query.
class DataError extends ReportError {}

const trendKeys = new Set([
    'stat_cost_for_roi2', 'statCostForRoi2',
    'total_pay_order_gmv_for_roi2', 'totalPayOrderGmvForRoi2',
    'product_show_count_for_roi2', 'productShowCountForRoi2',
    'product_click_count_for_roi2', 'productClickCountForRoi2',
    'product_click_rate_for_roi2', 'productClickRateForRoi2',
    'product_ctr_for_roi2', 'productCtrForRoi2'
]);

function trendMetrics(metrics) {
    return Object.fromEntries(Object.entries(metrics ?? {}).filter(([key]) => trendKeys.has(key)));
}

function offsetDay(date, offset) {
    return new Date(Date.parse(date + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
}

function timeRange(start, end = start) {
    return { StartTime: start + ' 00:00:00', EndTime: end + ' 23:59:59' };
}

function count(value, label) {
    const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    if (!Number.isSafeInteger(number) || number < 0) throw new DataError('千川未返回有效的' + label);
    return number;
}

async function verify(ctx) {
    ctx.signal?.throwIfAborted();
    await ctx.verify(ctx.page);
    ctx.signal?.throwIfAborted();
}

async function point(ctx, control) {
    await pointAt(ctx.page, control);
    await verify(ctx);
}

function delay(ctx, ms) {
    return timers.setTimeout(ms, undefined, { signal: ctx.signal });
}

async function poll(ctx, read, timeout = 20000) {
    const deadline = Date.now() + timeout;
    do {
        await verify(ctx);
        const found = await read();
        if (found) return found;
        await delay(ctx, 100);
    } while (Date.now() < deadline);
}

function samePage(url, target) {
    const current = new URL(url);
    return current.origin === target.origin && current.pathname.replace(/\/$/, '') === target.pathname;
}

async function runReport(ctx, url, collect) {
    await verify(ctx);
    const listener = (ctx.observe || observe)(ctx.page, ctx.account, ctx.signal, ctx.log);
    const report = {
        ...ctx,
        warn: message => (ctx.warn || ctx.progress)(ctx.shop + ' ' + message),
        matches: record => record.account === ctx.account && samePage(record.pageUrl, url),
        async verify(page) {
            await ctx.verify(page);
            if (!samePage(page.url(), url)) throw new ReportError('千川页面已切换，请重新采集');
        }
    };
    try {
        await ctx.page.goto(url.href, { waitUntil: 'domcontentloaded' });
        const name = ctx.page.locator('.qc-navigator-account .shop-name:not(.gray):visible').first();
        const deadline = Date.now() + 20000;
        while (!await name.isVisible() && Date.now() < deadline) {
            if (isLogin(ctx.page.url())) await verify(ctx);
            await delay(ctx, 100);
        }
        await verify(report);
        const result = await collect(report, listener.records);
        await verify(report);
        return cleanBusinessData(result);
    } finally {
        listener.dispose();
    }
}

function responseData(result) {
    if (result.status !== 200 || String(result.response?.status_code) !== '0' || !result.response.data) {
        const error = new DataError('千川查询失败（HTTP ' + (result.status || '无响应') + '）');
        error.accessDenied = [result.status, result.response?.status_code].some(code => ['401', '403'].includes(String(code)));
        throw error;
    }
    return result.response.data;
}

async function replay(ctx, template, body, reqFrom) {
    await verify(ctx);
    const result = await template.replay(body, reqFrom);
    await verify(ctx);
    return responseData(result);
}

async function* batches(ctx, start, end, fetchItem, size = ctx.job.concurrency) {
    for (let base = start; base <= end; base += size) {
        if (base !== start) await delay(ctx, 300);
        const indexes = Array.from({ length: Math.min(size, end - base + 1) }, (_, i) => base + i);
        const batch = await Promise.allSettled(indexes.map(fetchItem));
        const fatal = batch.find(r => r.status === 'rejected' && !(r.reason instanceof DataError));
        if (fatal) throw fatal.reason;
        for (const [index, result] of batch.entries()) {
            if (result.status === 'rejected') throw result.reason;
            yield { index: indexes[index], value: result.value };
        }
    }
}

async function dailyMetrics(ctx, label, collect) {
    const { startDate, endDate, date } = ctx.job;
    if (startDate === endDate) return {};
    const dates = [-2, -1, 0].map(offset => offsetDay(date, offset))
        .filter(day => day >= startDate && day <= endDate);
    const days = [];
    for (const [index, day] of dates.entries()) {
        if (index) await delay(ctx, 300);
        await verify(ctx);
        ctx.progress(label + ' 单日指标 ' + day);
        try {
            days.push({ date: day, items: await collect(day) });
        } catch (error) {
            if (!(error instanceof DataError)) throw error;
            await verify(ctx);
            ctx.warn(label + ' 单日指标缺失 ' + day);
        }
    }
    return days.length ? { dailyMetrics: days } : {};
}

module.exports = {
    DataError, trendKeys, trendMetrics, offsetDay, timeRange, count, verify, point, delay, poll,
    runReport, responseData, replay, batches, dailyMetrics
};
