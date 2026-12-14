const { origin, paths, ReportError } = require('./network');
const {
    DataError, trendMetrics, timeRange, count, verify, point, delay, poll, runReport, responseData, replay, batches, dailyMetrics
} = require('./product-report');

const searchWrap = '.aurora-qc-promotion-more-filter-select-input-wrap';
const searchField = searchWrap + ' input[placeholder="输入抖音号名称/ID后回车搜索"]:visible';
class SelectionChanged extends ReportError {}

function planUrl({ job, account, keyword }) {
    const url = new URL('/overall-prom', origin);
    url.search = new URLSearchParams({
        aavid: account, campaignType: '1', dateRange: job.startDate + ',' + job.endDate, uniTab: 'ad'
    });
    url.hash = '?' + new URLSearchParams({
        marGoal: '1', uniVideoTab: '1', overallPromViewTab: 'plan', smartBidType: '7',
        page: '1', pageSize: '10', sortType: 'desc', searchOption: '4', searchValue: keyword
    });
    return url;
}

function matchesFilter(params, { keyword, job }) {
    const filter = params?.AdFilter;
    const period = filter?.DataTimeRange ?? filter;
    const { StartTime, EndTime } = timeRange(job.startDate, job.endDate);
    return params?.SearchFilter?.Type === 4 && params.SearchFilter.Keyword === keyword
        && filter?.MarGoal === 1 && Number(filter.UniPromShopFilter?.UniPromShopView) === 1
        && period?.StartTime === StartTime && period?.EndTime === EndTime;
}

function selection(page) {
    return page.locator('label:visible').filter({ hasText: /^\s*商品自选\s*$/ }).first();
}

async function selected(page) {
    return await selection(page).locator('input[type="radio"]:checked').count() === 1;
}

async function verifySelection(page) {
    if (!await selected(page)) throw new SelectionChanged('商品自选状态已变化，请确认千川页面后重试');
}

async function ensureSelection(ctx, mark) {
    const { page } = ctx;
    const label = selection(page);
    const type = page.locator(searchWrap + ' .aurora-qc-select-content:visible').first();
    const input = page.locator(searchField).first();
    let nextAttempt = 0;
    const ready = await poll(ctx, async () => {
        if (!await label.isVisible()) return false;
        if (await selected(page)) return await type.isVisible() || await input.isVisible();
        if (Date.now() >= nextAttempt && !await label.locator('input[type="radio"]').isDisabled()) {
            await point(ctx, label);
            if (await selected(page)) return;
            mark();
            await label.click();
            nextAttempt = Date.now() + 500;
        }
    });
    if (!ready) throw new ReportError('等待商品自选及计划搜索栏超时');
}

async function searchByDouyin(ctx, mark) {
    const { page, keyword } = ctx;
    const input = page.locator(searchField).first();
    const option = page.locator('.aurora-qc-select-item-option:visible').filter({ hasText: /^\s*抖音号\s*$/ }).first();
    for (let attempt = 0; attempt < 2 && !await input.isVisible(); attempt++) {
        await verify(ctx);
        if (!await option.isVisible()) {
            const select = page.locator(searchWrap + ' .aurora-qc-select-content:visible').first();
            await point(ctx, select);
            await select.click();
            if (!await poll(ctx, () => option.isVisible())) throw new ReportError('等待抖音号搜索选项超时');
        }
        await point(ctx, option);
        await option.click();
        await poll(ctx, () => input.isVisible(), attempt ? 20000 : 1500);
    }
    if (!await input.isVisible()) throw new ReportError('等待抖音号搜索框超时');
    async function submit(text) {
        await point(ctx, input);
        if (text) mark();
        await input.fill(text);
        await verify(ctx);
        const icon = page.locator(searchWrap + ' .aurora-qc-promotion-more-filter-search-icon:visible').first();
        if (await icon.isVisible()) {
            await point(ctx, icon);
            await icon.click();
        } else await input.press('Enter');
    }
    if (await input.inputValue() === keyword) {
        const clear = page.locator(searchWrap + ' button.aurora-qc-input-clear-icon:not(.aurora-qc-input-clear-icon-hidden):visible').first();
        if (await clear.isVisible()) {
            await point(ctx, clear);
            await clear.click();
        } else await submit('');
        if (!await poll(ctx, async () => await input.inputValue() !== keyword)) throw new ReportError('抖音号搜索框未重置');
    }
    await submit(keyword);
}

async function visibleTotal(ctx, first) {
    const { page, keyword } = ctx;
    const input = page.locator(searchField).first();
    const rows = first.adInfos;
    if (!Array.isArray(rows) || !rows.length || !await input.isVisible() || await input.inputValue() !== keyword) return;
    for (const row of rows) {
        if (typeof row?.id !== 'string' || !/^\d+$/.test(row.id)
            || !await page.locator('#ad-name-' + row.id).isVisible()) return;
    }
    const label = page.locator('li.aurora-qc-pagination-total-text:visible').first();
    if (!await label.isVisible()) return;
    const total = (await label.textContent()).trim().match(/^共\s*([\d,]+)\s*条记录$/)?.[1].replaceAll(',', '');
    if (total && Number(total) >= rows.length) return { totalNum: total };
}

async function prepare(ctx, records) {
    const { page } = ctx;
    const tab = page.locator('[role=tab][id$="-tab-plan"][aria-selected="true"]:visible').first();
    if (!await poll(ctx, () => tab.isVisible())) throw new ReportError('等待计划视图超时');
    const input = page.locator(searchField).first();
    let submitted = false;
    const guarded = { ...ctx, verify: async target => {
        await ctx.verify(target);
        await verifySelection(target);
        if (submitted && (!await input.isVisible() || await input.inputValue() !== ctx.keyword)) {
            throw new ReportError('当前抖音号搜索条件已变化，请重新采集');
        }
    } };
    let after = 0;
    const mark = () => { after = records.at(-1)?.sequence ?? 0; };
    function preferredRequest(path, matches) {
        const candidates = records.filter(record => record.path === path && record.sequence > after
            && ctx.matches(record) && matches(record.body));
        return candidates.findLast(record => record.status === 200
            && String(record.response?.status_code) === '0' && record.response.data)
            ?? candidates.findLast(record => record.status === undefined)
            ?? candidates.findLast(record => record.status !== 0);
    }
    const listRequest = () => preferredRequest(paths.plans, body =>
        matchesFilter(body.Params, ctx) && Number(body.Params.PageParams?.Page) === 1);
    const summaryRequest = () => preferredRequest(paths.summary, body => matchesFilter(body, ctx));
    const completed = record => record?.status && record;

    for (let attempt = 0; attempt < 3; attempt++) {
        submitted = false;
        ctx.progress('确认商品自选');
        await ensureSelection(ctx, mark);
        try {
            ctx.progress('按抖音号查询计划');
            const started = await poll(guarded, () => summaryRequest() && listRequest(), 3000);
            let pendingSummary;
            if (!started || !await input.isVisible() || await input.inputValue() !== ctx.keyword) {
                const initial = summaryRequest();
                if (!listRequest() && initial?.status === undefined) pendingSummary = initial;
                await searchByDouyin(guarded, mark);
            }
            submitted = true;
            const template = await poll(guarded, () => completed(listRequest()));
            if (!template) throw new ReportError('等待抖音号计划列表首页响应超时');
            const first = responseData(template);
            const summaryRecord = await poll(guarded, () => completed(summaryRequest() || pendingSummary));
            const summary = summaryRecord ? responseData(summaryRecord) : await visibleTotal(ctx, first);
            if (!summary) throw new ReportError('等待抖音号计划汇总响应超时');
            if (summary.sessionId && first.sessionId && summary.sessionId !== first.sessionId) {
                throw new ReportError('计划汇总与列表会话不一致');
            }
            const total = count(summary.totalNum, '计划总数');
            let optional;
            if (total && first.sessionId) {
                optional = await poll(guarded, () => completed(preferredRequest(paths.planOptional, body =>
                    (body.SessionId ?? body.SessionID) === first.sessionId
                    && (body.SessionID ?? body.SessionId) === first.sessionId)), 2500);
            }
            await verify(guarded);
            return { guarded, template, first, summary, total, optional };
        } catch (error) {
            if (!(error instanceof SelectionChanged) || attempt === 2) throw error;
            mark();
        }
    }
}

function planSnapshot(plan, required, optional) {
    const { id } = plan;
    return {
        id, name: plan.name || id, details: { ...plan, ...optional?.adInfos?.find(item => item.id === id) },
        metrics: { ...required.adStatsMap?.[id]?.metrics, ...optional?.adStatsMap?.[id]?.metrics },
        goods: optional?.adGoodsMap?.[id] ?? required.adGoodsMap?.[id] ?? [],
        pairs: optional?.adId2PairsMap?.[id] ?? {},
        accounts: optional?.adRoomInfoMap?.[id] ?? required.adRoomInfoMap?.[id] ?? [],
        dimensions: optional?.adDimensionsMap?.[id] ?? required.adDimensionsMap?.[id] ?? {},
        materials: optional?.adShowMaterialInfoMap?.[id] ?? [],
        recommendedRoi: optional?.suggestedRoi2GoalMap?.[id] ?? {}
    };
}

function validatePage(data, page, size, expected) {
    const rows = data.adInfos ?? (expected === 0 ? [] : null);
    if (!Array.isArray(rows) || rows.length > size || (expected != null && rows.length !== expected)
        || (data.pagination?.page != null && Number(data.pagination.page) !== page)
        || (data.pagination?.pageSize != null && Number(data.pagination.pageSize) !== size)) {
        throw new DataError('计划列表第 ' + page + ' 页数据不完整');
    }
    return rows;
}

function remember(plan, ids, account) {
    if (typeof plan?.id !== 'string' || !/^\d+$/.test(plan.id) || ids.has(plan.id)) {
        throw new DataError('计划分页重复或缺少有效 ID');
    }
    if (String(plan.advId) !== account) throw new ReportError('计划所属账户发生变化');
    ids.add(plan.id);
}

function checkSupplement(data, required, rows, page, account) {
    if ((data.sessionId && data.sessionId !== required.sessionId)
        || (data.pagination?.page != null && Number(data.pagination.page) !== page)) {
        throw new ReportError('计划补充数据与当前会话不一致');
    }
    const ids = new Set(rows.map(row => row.id));
    if (data.adInfos?.some(row => !ids.has(row?.id) || (row.advId != null && String(row.advId) !== account))) {
        throw new ReportError('计划补充数据与当前账户或计划不一致');
    }
    for (const key of ['adStatsMap', 'adGoodsMap', 'adId2PairsMap', 'adRoomInfoMap', 'adDimensionsMap',
        'adShowMaterialInfoMap', 'suggestedRoi2GoalMap']) {
        if (Object.keys(data[key] ?? {}).some(id => !ids.has(id))) throw new ReportError('计划补充数据与当前计划不一致');
    }
}

async function collectPages({ guarded: ctx, first, summary, total, template, optional }) {
    const { startDate, endDate, date } = ctx.job;
    const { Params } = template.body;
    const pageSize = count(Params.PageParams.PageSize, '计划每页条数');
    if (!pageSize) throw new ReportError('千川未返回有效的计划每页条数');
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const ids = new Set();
    const products = new Map();
    const planRows = [];
    const listPages = [];
    let missing = 0;

    function requiredPage(page, AdFilter = Params.AdFilter) {
        return replay(ctx, template, {
            ...template.body, Params: { ...Params, AdFilter, PageParams: { ...Params.PageParams, Page: page } }
        });
    }

    async function fetchPage(page) {
        const required = page === 1 ? first : await requiredPage(page);
        const rows = validatePage(required, page, pageSize, Math.min(pageSize, total - (page - 1) * pageSize));
        for (const plan of rows) remember(plan, ids, ctx.account);
        let extra;
        if (optional && required.sessionId) {
            try {
                extra = page === 1 ? responseData(optional) : await replay(ctx, optional, {
                    ...optional.body, SessionId: required.sessionId, SessionID: required.sessionId
                });
                checkSupplement(extra, required, rows, page, ctx.account);
            } catch (error) {
                if (!(error instanceof DataError)) throw error;
            }
        }
        if (rows.length && !extra && (required.sessionId || Params.NeedRequestOptional)) missing++;
        return { page, rows, required, extra };
    }

    function storePage({ page, rows, required, extra }) {
        for (const plan of rows) {
            const row = planSnapshot(plan, required, extra);
            planRows.push(row);
            for (const item of row.goods) {
                if (typeof item?.id !== 'string' || !item.id) continue;
                const product = products.get(item.id) || {
                    id: item.id, name: item.name || item.id, details: item, spendCents: null, plans: []
                };
                if (product.plans.at(-1)?.id !== row.id) product.plans.push({ id: row.id, name: row.name });
                products.set(item.id, product);
            }
        }
        listPages.push({ page, required, ...(extra && { optional: extra }) });
        ctx.progress('采集计划 ' + planRows.length + '/' + total);
    }

    async function collectDay(day) {
        const filter = Params.AdFilter;
        const adFilter = filter.DataTimeRange
            ? { ...filter, DataTimeRange: { ...filter.DataTimeRange, ...timeRange(day) } }
            : { ...filter, ...timeRange(day) };
        const items = [];
        const seen = new Set();
        for await (const { index, value } of batches(ctx, 1, pageCount + 1, page => requiredPage(page, adFilter))) {
            const rows = validatePage(value, index, pageSize);
            for (const plan of rows) {
                remember(plan, seen, ctx.account);
                if (ids.has(plan.id)) items.push({ id: plan.id, metrics: trendMetrics(value.adStatsMap?.[plan.id]?.metrics) });
            }
            if (items.length === ids.size || rows.length < pageSize) return items;
        }
        throw new DataError('单日计划列表分页未完成');
    }

    storePage(await fetchPage(1));
    for await (const { value } of batches(ctx, 2, pageCount, fetchPage)) storePage(value);
    if (missing) ctx.warn('计划补充数据缺失 ' + missing + ' 页');
    const daily = ids.size ? await dailyMetrics(ctx, '乘方', collectDay) : {};
    await verify(ctx);
    return {
        startDate, endDate, date, keyword: ctx.keyword, plansChecked: ids.size, planRows,
        productCount: products.size, products: [], allProducts: [...products.values()],
        summary: summary.totalMetrics?.metrics ?? {}, listPages, ...daily
    };
}

async function collectProducts(context) {
    return runReport(context, planUrl(context), async (ctx, records) => ({
        products: await collectPages(await prepare(ctx, records))
    }));
}

module.exports = { collectProducts };
