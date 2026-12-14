const { origin, paths, ReportError, observe } = require('./network');
const { watchPage } = require('./collection-log');
const { prepareReportPage } = require('./entry');
const { readIdentity, shopName, isLogin } = require('./shop');

const startFields = ['StartTime', 'startTime', 'start_time', 'startDate'];
const endFields = ['EndTime', 'endTime', 'end_time', 'endDate'];
const costFields = ['stat_cost_for_overall_roi2', 'stat_cost_for_roi2',
    'approx_author_stat_cost_for_overall_roi2_fork', 'stat_cost'];
const pause = () => new Promise(resolve => setTimeout(resolve, 100));
const hasAccountOrChallenge = page => readIdentity(page, true, () => true);

function metricValue(metric, percentage = false) {
    if (!['string', 'number'].includes(typeof metric?.ValueStr)) return;
    const display = String(metric.ValueStr).trim();
    const hasPercent = percentage && display.endsWith('%');
    const text = (hasPercent ? display.slice(0, -1) : display).replace(/,/g, '').trim();
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return;
    const number = Number(text) / (hasPercent ? 100 : 1);
    if (Number.isFinite(number) && (!percentage || number <= 1)) return number;
}

function hourlyMetrics(metrics) {
    const cost = costFields.map(key => metricValue(metrics?.[key])).find(value => value !== undefined);
    const gmv = metricValue(metrics?.total_pay_order_gmv_include_coupon_for_roi2);
    const refund = metrics?.total_refund_order_gmv_for_roi2_1h_rate;
    let refundRate1h = metricValue(refund, true);
    if (gmv === 0 && /^(?:[-—]|)$/.test(String(refund?.ValueStr ?? 'missing').trim())) refundRate1h = 0;
    if (cost !== undefined && gmv !== undefined && refundRate1h !== undefined) return { cost, gmv, refundRate1h };
}

function hourlyRows({ status, response }, date) {
    const code = response?.code ?? response?.status_code ?? response?.BaseResp?.StatusCode ?? response?.data?.BaseResp?.StatusCode;
    const stats = response?.data?.StatsData;
    if (status !== 200 || (code != null && !['0', '200'].includes(String(code))) || !Array.isArray(stats?.Rows)) return;
    if (stats.TotalCount != null && Number(stats.TotalCount) !== stats.Rows.length) return;
    if (!stats.Rows.length) {
        const total = Array.isArray(stats.Totals) ? stats.Totals[0] : stats.Totals;
        const metrics = hourlyMetrics(total?.Metrics ?? total);
        if (metrics?.cost === 0 && metrics.gmv === 0) return [];
        return;
    }
    const rows = new Map();
    for (const row of stats.Rows) {
        const stamp = String(row?.Dimensions?.stat_time_hour?.ValueStr ?? '').trim();
        const match = stamp.match(/^(?:(\d{4}-\d{2}-\d{2})[ T])?([01]?\d|2[0-3])(?::00(?::00)?)?$/);
        const metrics = hourlyMetrics(row?.Metrics);
        if (!match || (match[1] && match[1] !== date) || !metrics) return;
        const time = match[2].padStart(2, '0') + ':00:00';
        if (rows.has(time)) return;
        rows.set(time, { date, time, ...metrics });
    }
    return [...rows.values()].sort((left, right) => left.time.localeCompare(right.time));
}

function calendarDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|[ T])/.test(value)) return '';
    const day = value.slice(0, 10);
    const parsed = new Date(day + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : '';
}

function isDetail(url) {
    return url.origin === origin && /^\/(?:overall-prom|uni-prom)\/detail\/?$/.test(url.pathname);
}

function detailScope(href, account) {
    const url = new URL(href);
    const path = url.pathname.replace(/\/$/, '');
    const ids = url.searchParams.getAll('aavid');
    const plans = url.searchParams.getAll('adId');
    if (!isDetail(url) || ids.length !== 1 || ids[0] !== account || plans.length !== 1 || !/^\d+$/.test(plans[0])) return;
    return { account, path, planId: plans[0] };
}

function matchesDetail(scope, href) {
    const current = detailScope(href, scope.account);
    return current?.planId === scope.planId && current.path === scope.path;
}

function nativeTemplate(record, scope) {
    if (record.path !== paths.material || record.account !== scope.account || !matchesDetail(scope, record.pageUrl)) return;
    const { searchParams } = new URL(record.url);
    const sources = searchParams.getAll('reqFrom');
    const plans = searchParams.getAll('adId');
    if (sources.length !== 1 || sources[0] !== 'compareTrend'
        || (plans.length && (plans.length !== 1 || plans[0] !== scope.planId))) return;
    const { body } = record;
    const conditions = body.Filters?.Conditions ?? [];
    if (!Array.isArray(conditions)) return;
    for (const condition of conditions) {
        if (!['ad_id', 'advertiser_id'].includes(condition?.Field)) continue;
        const expected = condition.Field === 'ad_id' ? scope.planId : scope.account;
        const values = condition.Values;
        if (!Array.isArray(values) || values.length !== 1 || String(values[0]) !== expected) return;
    }
    const startKeys = startFields.filter(key => Object.hasOwn(body, key));
    const endKeys = endFields.filter(key => Object.hasOwn(body, key));
    const date = calendarDay(body[startKeys[0]]);
    if (!date || !endKeys.length || [...startKeys, ...endKeys].some(key => calendarDay(body[key]) !== date)
        || (body.reqFrom != null && body.reqFrom !== 'compareTrend')
        || (body.adId != null && String(body.adId) !== scope.planId)
        || (body.PageParams?.Offset != null && Number(body.PageParams.Offset) !== 0)) return;
    return { record, startKeys, endKeys, date };
}

function livePage({ action, names, switched, preferred, opened, account, press }) {
    async function click(node, result) {
        const pointer = window[Symbol.for('w-assistant.pointer')];
        const target = typeof result === 'string' ? result : 'plan-' + (result.planId ?? '');
        if (!press) {
            node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
            await pointer?.move(node);
            return { pointed: target };
        }
        if (press !== target) return;
        // 详情页沿用 DOM 点击，不会产生 Playwright 的 pointerdown。
        pointer?.press();
        node.click();
        return result;
    }
    function displayed(node) {
        if (!node?.isConnected) return false;
        for (let current = node; current; current = current.parentElement) {
            const style = window.getComputedStyle(current);
            if (current.hidden || current.getAttribute('aria-hidden') === 'true' || style.display === 'none'
                || ['hidden', 'collapse'].includes(style.visibility) || Number.parseFloat(style.opacity) < 0.98) return false;
        }
        return true;
    }
    const visible = node => node.getClientRects().length && displayed(node);
    const enabled = node => !node.disabled && node.getAttribute('aria-disabled') !== 'true';
    const label = node => node.textContent.trim();
    const matching = node => visible(node) && names.includes(label(node));
    const all = (selector, root = document) => [...root.querySelectorAll(selector)];

    function liveTabs() {
        const candidates = [];
        for (const live of all('[role="tab"]')) {
            if (!visible(live) || label(live) !== '直播') continue;
            const list = live.closest('[role="tablist"]');
            if (!list) continue;
            const products = all('[role="tab"]', list).filter(tab => tab.closest('[role="tablist"]') === list
                && label(tab) === '商品' && visible(tab));
            const panelId = live.getAttribute('aria-controls') ?? (/^rc-tabs-.*-tab-/.test(live.id) ? live.id.replace('-tab-', '-panel-') : '');
            const panel = panelId && document.getElementById(panelId);
            if (products.length === 1 && panel?.getAttribute('role') === 'tabpanel') candidates.push({ live, product: products[0], panel });
        }
        if (candidates.length === 1) return candidates[0];
    }
    function selected(tab) {
        const state = tab.getAttribute('aria-selected');
        if (state != null) return state === 'true';
        return Boolean(tab.closest('.ant-tabs-tab-active, .rc-tabs-tab-active, .aurora-qc-tabs-tab-active'));
    }
    function liveTable(panel) {
        if (!displayed(panel)) return;
        const hasColumn = (root, columns) => all('thead th, thead td, [role="columnheader"]', root).some(cell =>
            visible(cell) && [cell, ...all('span, div', cell)].some(item => visible(item) && columns.includes(label(item))));
        const live = ['抖音号', '被投抖音号'];
        const product = ['商品', '商品信息', '商品名称', '商品ID', '商品名称/ID', '商品名称/商品ID'];
        const bodies = all('table tbody').filter(displayed);
        if (bodies.some(body => panel.contains(body))) return hasColumn(panel, live) && !hasColumn(panel, product) ? panel : null;

        // Aurora 可能把表头和表体拆成两张表，放在空的 tabpanel 外。
        const widgets = '.qc-table-inner-ui-table, .ovui-table__container, [class*="aurora-qc-table"], [class*="aurora-table"], .ant-table-wrapper, .ant-table-container, .table-container';
        const scopes = new Set();
        for (const table of all('table')) {
            if (!visible(table) || !hasColumn(table, live)) continue;
            let scope = table;
            while (scope && scope !== document.body && !bodies.some(body => scope.contains(body))) {
                scope = scope.parentElement?.closest(widgets);
            }
            if (scope && scope !== document.body && !hasColumn(scope, product)) scopes.add(scope);
        }
        if (scopes.size === 1) return scopes.values().next().value;
    }
    if (action === 'list' || action === 'open') {
        const tabs = liveTabs();
        if (!tabs) return;
        const { live, product, panel } = tabs;
        if (!selected(live) && selected(product) && !switched && enabled(live)) {
            return click(live, 'switched');
        }
        if (!selected(live) || selected(product)) return;
        const table = liveTable(panel);
        const spinner = '.aurora-spin-spinning, .ant-spin-spinning, [class*="spin-spinning"]';
        if (!table || [panel, table].some(root => all(spinner, root).some(displayed))) return;
        const selectors = ['.oc-promotion-live-adinfo-pointer', 'a, button, [role="button"], .aurora-qc-typography-content', 'span, div'];
        const matches = [];
        for (const row of all('tbody tr', table).filter(visible)) {
            for (const selector of selectors) {
                const title = all(selector, row).filter(matching).at(-1);
                if (title) {
                    matches.push(title);
                    break;
                }
            }
        }
        if (matches.length > 1) return 'multiple';
        const title = matches[0];
        if (!title) return;
        if (action === 'list') return 'ready';
        const href = title.closest('a[href]')?.href;
        let planId;
        if (href) {
            const url = new URL(href);
            const ids = url.searchParams.getAll('aavid');
            const plans = url.searchParams.getAll('adId');
            if (url.origin !== location.origin || url.username || url.password
                || (url.pathname !== location.pathname && !/^\/(?:overall-prom|uni-prom)\/detail\/?$/.test(url.pathname))
                || (ids.length && (ids.length !== 1 || ids[0] !== account))
                || (plans.length && (plans.length !== 1 || !/^\d+$/.test(plans[0])))) return 'invalid';
            planId = plans[0];
        }
        return click(title, { planId });
    }

    const titles = all('[class*="detailHeader-"] [class*="titleRow-"] [class^="title-"]').filter(visible);
    if (titles.length !== 1 || !names.includes(label(titles[0]))) return false;
    if (action === 'title') return true;
    for (const panel of all('.ovui-range-picker__popper--show, .aurora-qc-picker-dropdown').filter(visible)) {
        const choices = all('.oc-range-picker-shortcut .ovui-shortcut, button, [role="button"], span, div', panel)
            .filter(item => visible(item) && enabled(item) && ['昨天', '今天'].includes(label(item)));
        const day = choices.some(item => label(item) === preferred) ? preferred : '昨天';
        const matches = choices.filter(item => label(item) === day);
        const shortcut = matches.find(item => item.matches('.ovui-shortcut, button, [role="button"]')) ?? matches.at(-1);
        if (shortcut) return click(shortcut, 'triggered');
    }
    if (opened) return;
    const control = all('.aurora-qc-picker-range input[date-range="start"], input[placeholder="请选择开始日期"]')
        .find(input => visible(input) && enabled(input))
        ?? all('#app-container .oc-promotion-tool-bar .oc-space.oc-space-horizontal')
            .find(item => visible(item) && /\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(label(item)));
    if (control) return click(control, 'opened');
}

async function liveAction(page, params, check, beforeClick) {
    const state = await page.evaluate(livePage, params);
    if (!state?.pointed) return state;
    // 移动期间可能需要人工验证，恢复后重新匹配当前控件再点击。
    await check();
    beforeClick?.();
    return page.evaluate(livePage, { ...params, press: state.pointed });
}

async function openPlan({ page, account, verify, signal }, names, beforeClick) {
    signal?.throwIfAborted();
    await page.bringToFront();
    await verify(page);
    const current = new URL(page.url());
    if (current.origin !== origin || current.pathname !== '/overall-prom' || current.searchParams.get('aavid') !== account) {
        await page.goto(origin + '/overall-prom?aavid=' + account, { waitUntil: 'domcontentloaded', timeout: 30000 });
    }
    const deadline = Date.now() + 12000;
    let switched = false;
    async function check() {
        signal?.throwIfAborted();
        await verify(page);
        signal?.throwIfAborted();
    }
    while (Date.now() < deadline) {
        signal?.throwIfAborted();
        if (page.isClosed()) throw new ReportError('千川页面已关闭');
        if (isLogin(page.url())) await verify(page);
        const list = new URL(page.url());
        if (list.origin === origin && /^\/(?:overall-prom|uni-prom\/overall)\/?$/.test(list.pathname)
            && await hasAccountOrChallenge(page)) {
            await verify(page);
            const state = await liveAction(page, { action: 'list', names, switched }, check);
            if (state === 'multiple') throw new ReportError('直播计划列表中存在多个同名计划');
            if (state === 'switched') switched = true;
            if (state === 'ready') {
                await verify(page);
                signal?.throwIfAborted();
                const target = await liveAction(page, { action: 'open', names, switched: true, account }, check, beforeClick);
                if (!target || typeof target !== 'object') throw new ReportError('直播计划列表已变化，请重新采集');
                return target;
            }
        }
        await pause();
    }
    throw new ReportError('未确认乘方列表中的直播计划');
}

async function waitDetail({ account, signal, verify, page: mainPage, attachPage }, getPage, names, target) {
    const deadline = Date.now() + 12000;
    let attached = mainPage;
    while (Date.now() < deadline) {
        signal?.throwIfAborted();
        const page = getPage();
        if (page.isClosed()) throw new ReportError('直播计划详情页已关闭');
        if (isLogin(page.url())) await verify(page);
        const scope = detailScope(page.url(), account);
        if (scope) {
            target.planId ??= scope.planId;
            if (scope.planId !== target.planId) throw new ReportError('千川直播计划已切换');
            if (page !== attached) {
                attachPage?.(page);
                await prepareReportPage(page);
                attached = page;
            }
        }
        if (scope && await hasAccountOrChallenge(page)) {
            await verify(page);
            try {
                if (await page.evaluate(livePage, { action: 'title', names })) return scope;
            } catch (error) {
                if (!error.message.includes('Execution context was destroyed')) throw error;
            }
        }
        await pause();
    }
    throw new ReportError('无法确认当前账户的直播计划详情');
}

async function ensureTemplate(records, scope, verifyDetail, trigger, progress) {
    // The detail title can render before the native trend request is dispatched.
    let nextClick = Date.now() + 1000;
    let attempts = 0, pickerDeadline = 0, opened = false;
    for (;;) {
        await verifyDetail();
        let pendingUntil = Infinity;
        for (let index = records.length - 1; index >= 0; index--) {
            const record = records[index];
            const template = nativeTemplate(record, scope);
            if (!template) continue;
            if (record.status === undefined) pendingUntil = Math.min(pendingUntil, record.startedAt + 20000);
            else if (hourlyRows(record, template.date)) return template;
        }
        const now = Date.now();
        if (pendingUntil !== Infinity) {
            if (now >= pendingUntil) throw new ReportError('等待直播小时统计响应超时');
        } else if (now >= nextClick) {
            if (attempts === 4) throw new ReportError('等待直播小时统计请求超时，已重试 3 次');
            if (!pickerDeadline) pickerDeadline = now + 12000;
            if (now >= pickerDeadline) throw new ReportError('未找到直播计划日期控件或单日快捷项');
            // 重复选择同一天可能不刷新趋势。
            const result = await trigger(attempts % 2 ? '今天' : '昨天', opened);
            if (result === false) throw new ReportError('千川直播计划已切换');
            if (result === 'opened') {
                opened = true;
                continue;
            }
            if (result === 'triggered') {
                if (attempts) progress('直播小时统计请求重试 ' + attempts + '/3');
                attempts++;
                nextClick = Date.now() + 3000;
                opened = false;
                pickerDeadline = 0;
            }
        }
        await pause();
    }
}

async function fetchDays({ startDate, endDate }, template, verifyDetail, progress) {
    const dates = [];
    for (let stamp = Date.parse(startDate); stamp <= Date.parse(endDate); stamp += 86400000) {
        dates.push(new Date(stamp).toISOString().slice(0, 10));
    }
    let completed = 0;
    async function fetchDay(date) {
        const { record, startKeys, endKeys } = template;
        const body = { ...record.body };
        for (const key of startKeys) body[key] = date + ' 00:00:00';
        for (const key of endKeys) body[key] = date + ' 23:59:59';
        await verifyDetail();
        let result = await record.replay(body);
        await verifyDetail();
        if (result.status === 0 || result.status >= 500) {
            result = await record.replay(body);
            await verifyDetail();
        }
        const rows = hourlyRows(result, date);
        if (!rows) throw new ReportError(date + ' 未返回有效的直播小时明细（HTTP ' + (result.status || '无响应') + '）');
        progress('直播业绩 ' + (++completed) + '/' + dates.length + ' 天');
        return rows;
    }
    const rows = [];
    for (let offset = 0; offset < dates.length; offset += 2) {
        const batch = await Promise.allSettled(dates.slice(offset, offset + 2).map(fetchDay));
        const failure = batch.find(entry => entry.status === 'rejected');
        if (failure) throw failure.reason;
        for (const entry of batch) rows.push(...entry.value);
    }
    return { performance: { startDate, endDate, rows } };
}

async function collectPerformance(ctx) {
    const { page, account, shop, job, verify, signal, stageState = {}, progress = () => {} } = ctx;
    const names = [shop, shopName(shop, 'performance')];
    let popup, closing, unwatch;
    let observer = observe(page, account, signal, ctx.log);
    const blankPopups = new Map();
    function closePopup() {
        if (popup && !popup.isClosed() && !closing) {
            ctx.log?.('detail_close');
            closing = popup.close().catch(() => {});
        }
        return closing;
    }
    function onPopup(child) {
        const inspect = () => {
            if (popup || !isDetail(new URL(child.url()))) return;
            popup = child;
            unwatch = watchPage(popup, 'detail', ctx.log, () => Boolean(signal?.aborted));
            observer.dispose();
            observer = observe(child, account, signal, ctx.log);
            signal?.addEventListener('abort', closePopup, { once: true });
        };
        if (child.url() === 'about:blank') {
            blankPopups.set(child, inspect);
            child.on('framenavigated', inspect);
        } else inspect();
    }
    function stopListening() {
        page.off('popup', onPopup);
        for (const [child, inspect] of blankPopups) child.off('framenavigated', inspect);
        blankPopups.clear();
    }
    try {
        if (!stageState.target || !detailScope(page.url(), account)) {
            stageState.target = await openPlan(ctx, names, () => {
                // 上一次访问同一计划时发出的请求也可能在跳转后才返回。
                observer.records.length = 0;
                page.on('popup', onPopup);
            });
        }
        const scope = await waitDetail(ctx, () => popup ?? page, names, stageState.target);
        stopListening();
        const detail = popup ?? page;
        await detail.bringToFront();
        async function verifyDetail() {
            signal?.throwIfAborted();
            if (popup) await verify(page);
            await verify(detail);
            if (!matchesDetail(scope, detail.url()) || !await detail.evaluate(livePage, { action: 'title', names })) {
                throw new ReportError('千川直播计划已切换，请重新采集');
            }
            signal?.throwIfAborted();
        }
        const trigger = (preferred, opened) => liveAction(detail, { action: 'trigger', names, preferred, opened }, verifyDetail);
        const template = await ensureTemplate(observer.records, scope, verifyDetail, trigger, progress);
        const data = await fetchDays(job, template, verifyDetail, progress);
        await verifyDetail();
        return data;
    } finally {
        stopListening();
        observer.dispose();
        signal?.removeEventListener('abort', closePopup);
        unwatch?.();
        await closePopup();
    }
}

module.exports = { collectPerformance };
