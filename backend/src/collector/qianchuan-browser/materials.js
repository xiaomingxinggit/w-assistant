const { isDeepStrictEqual } = require('node:util');
const { ReportError, origin, paths } = require('./network');
const {
    DataError, trendKeys, trendMetrics, offsetDay, timeRange, count, point, delay, poll,
    runReport, replay, batches, dailyMetrics
} = require('./product-report');

const materialPath = '/dataV3/roi2-material-analysis';
const pageSize = 100;
const detailLimit = 50;
const spendOrder = [{ Field: 'stat_cost_for_roi2', Type: 2 }];
const group = 'user_group_label_name';
const groupNames = new Set([
    'genz', 'z世代', '小镇青年', '新锐白领', '都市蓝领', '资深中产', '小镇中老年', '都市银发', '精致妈妈'
]);
const audienceDimensions = [group, 'age', 'gender', 'province_name', 'city_name'];
const audienceMetrics = [
    'product_show_count_for_audience', 'total_pay_order_gmv_include_coupon_for_roi2', 'product_click_count_for_audience'
];
const associationMetrics = [
    'stat_cost_for_roi2', 'total_pay_order_gmv_for_roi2', 'total_prepay_and_pay_order_roi2',
    'total_cost_per_pay_order_for_roi2', 'total_prepay_and_pay_settle_roi2_1h',
    'total_order_settle_amount_for_roi2_1h', 'total_order_settle_count_for_roi2_1h',
    'total_cost_per_pay_order_settle_for_roi2_1h', 'total_refund_order_gmv_for_roi2_1h_rate',
    'stat_cost_for_overall_roi2', 'total_prepay_and_pay_settle_overall_roi2_1h',
    'total_cost_per_pay_order_settle_for_overall_roi2_1h', 'shop_estimated_comission_cost'
];

function matchesTemplate(entry, ctx) {
    if (entry.path !== paths.material || !ctx.matches(entry) || !entry.replay
        || entry.status !== 200 || String(entry.response?.status_code) !== '0') return false;
    const { account } = ctx;
    const { body } = entry;
    const url = new URL(entry.url);
    if (url.searchParams.get('aavid') !== account || (body.aavid != null && String(body.aavid) !== account)
        || body.DataSetKey !== 'roi2_video_material_analysis'
        || (body.reqFrom ?? url.searchParams.get('reqFrom')) !== 'roi2_material_list') return false;
    const conditions = body.Filters?.Conditions;
    if (!Array.isArray(conditions)) return false;
    function matches(field, value, optional = false) {
        const filters = conditions.filter(c => c?.Field === field);
        if (!filters.length) return optional;
        return filters.length === 1 && filters[0].Values?.length === 1 && String(filters[0].Values[0]) === value;
    }
    return matches('advertiser_id', account, true) && matches('marketing_goal', '1') && matches('material_type', '3');
}

async function materialTemplate(ctx, records) {
    const { page } = ctx;
    const tab = page.locator('[role=tab]:visible').filter({ hasText: /^\s*视频素材\s*$/ }).first();
    const radio = page.locator('label:visible').filter({ hasText: /^\s*推商品\s*$/ }).first();
    const checked = () => radio.locator('input').isChecked();
    let after = 0;
    async function select(control, selected) {
        if (await selected()) return;
        await point(ctx, control);
        // 页面可能在指针移动时自动选中并发出唯一一次素材请求。
        if (await selected()) return;
        after = records.at(-1)?.sequence ?? 0;
        await control.click();
    }
    if (!await poll(ctx, () => tab.isVisible())) throw new ReportError('等待视频素材标签超时');
    await select(tab, async () => await tab.getAttribute('aria-selected') === 'true');
    if (!await poll(ctx, () => radio.isVisible())) throw new ReportError('等待推商品筛选超时');
    const find = () => records.findLast(record => record.sequence > after && matchesTemplate(record, ctx));
    const current = async () => await checked() && find();
    if (!await checked()) {
        await select(radio, checked);
    } else if (!await poll(ctx, find, 1200)) {
        const live = page.locator('label:visible').filter({ hasText: /^\s*推直播间\s*$/ }).first();
        if (await live.isVisible()) {
            await point(ctx, live);
            if (!find()) {
                await live.click();
                await delay(ctx, 250);
                await select(radio, current);
            }
        }
    }
    const template = await poll(ctx, current);
    if (!template) throw new ReportError('等待当前店铺的推商品素材请求超时');
    return template;
}

function assertAccount(rows, account) {
    if (rows.some(row => {
        const owner = row?.Dimensions?.advertiser_id?.Value;
        return owner != null && String(owner) !== account;
    })) throw new ReportError('素材所属账户发生变化');
}

function checkMaterialPage(data, index) {
    const stats = data.StatsData;
    for (const meta of [stats, stats?.PageParams, stats?.pagination, data.PageParams, data.pagination]) {
        if (!meta) continue;
        const offset = meta.Offset ?? meta.offset;
        const limit = meta.Limit ?? meta.limit ?? meta.PageSize ?? meta.pageSize;
        const page = meta.Page ?? meta.page;
        if ((offset != null && count(offset, '素材分页偏移量') !== index * pageSize)
            || (limit != null && count(limit, '素材分页条数') !== pageSize)
            || (page != null && count(page, '素材分页页码') !== index + 1)) {
            throw new DataError('素材分页与请求不一致，已保留原有归档');
        }
    }
}

async function materialRange(ctx, template, request) {
    const fetchPage = async index => {
        const PageParams = { ...request.PageParams, Offset: index * pageSize };
        const data = await replay(ctx, template, { ...request, PageParams });
        checkMaterialPage(data, index);
        return data.StatsData;
    };
    const first = await fetchPage(0);
    const total = count(first?.TotalCount, '素材总数');
    const rows = [];
    const pages = [];
    function append(stats) {
        const items = stats?.Rows ?? (total === 0 ? [] : null);
        if (!Array.isArray(items) || items.length !== Math.min(pageSize, total - rows.length)
            || (stats?.TotalCount != null && count(stats.TotalCount, '素材总数') !== total)) {
            throw new DataError('素材分页不完整，已保留原有归档');
        }
        assertAccount(items, ctx.account);
        // Material IDs may legitimately repeat, so compare the entire ordered page.
        if (pages.some(page => isDeepStrictEqual(page, items))) {
            throw new DataError('素材分页重复，已保留原有归档');
        }
        pages.push(items);
        rows.push(...items);
        ctx.progress('素材 ' + rows.length + '/' + total);
    }
    append(first);
    for await (const { value } of batches(ctx, 1, Math.ceil(total / pageSize) - 1, fetchPage)) append(value);
    return { rows, total: first.TotalCount, totals: first.Totals };
}

function topRows(rows) {
    const spend = row => Number(row?.Metrics?.stat_cost_for_roi2?.Value) || 0;
    const unique = new Map();
    for (const row of [...rows].sort((a, b) => spend(b) - spend(a))) {
        const id = row?.Dimensions?.material_id?.Value;
        if (typeof id === 'string' && /^\d+$/.test(id) && !unique.has(id)) unique.set(id, row);
        if (unique.size === detailLimit) break;
    }
    return unique;
}

function detailFilters(account, id, association = false) {
    const fields = {
        advertiser_id: account, marketing_goal: '1', ...(association && { adlab_mode_fork: '1' }),
        material_id: id, material_type: '3'
    };
    return {
        ConditionRelationshipType: 1,
        Conditions: Object.entries(fields).map(([Field, value]) => ({ Field, Operator: 7, Values: [value] }))
    };
}

function summary(stats) {
    const total = Array.isArray(stats.Totals) ? stats.Totals[0] : stats.Totals;
    return total?.Metrics ?? total ?? {};
}

function associatedProduct(row) {
    const id = row?.Dimensions?.qianchuan_product_id?.Value;
    if (typeof id !== 'string' || !id.trim()) throw new DataError('关联商品缺少有效 ID');
    const name = row.Dimensions.qianchuan_product_name?.Value;
    return {
        id, name: typeof name === 'string' ? name : id, dimensions: row.Dimensions, metrics: row.Metrics ?? {},
        ...(row.Fields && Object.keys(row.Fields).length ? { fields: row.Fields } : {})
    };
}

async function collectAssociations(ctx, template, rows) {
    const { startDate, endDate } = ctx.job;
    const candidates = [...topRows(rows.filter(row => Number(row?.Metrics?.material_related_product_cnt?.Value) > 0))];
    const collectedAt = new Date().toISOString();
    async function fetchItem(index) {
        const [id, row] = candidates[index];
        const name = String(row.Dimensions.material_name_v2?.Value || id);
        try {
            const { StatsData: stats } = await replay(ctx, template, {
                ...timeRange(startDate, endDate), refer: template.body.refer || '',
                DataSetKey: 'roi2_product_analysis', Metrics: associationMetrics,
                Dimensions: ['qianchuan_product_id', 'qianchuan_product_name', 'qianchuan_product_image'],
                Filters: detailFilters(ctx.account, id, true), OrderBy: spendOrder,
                PageParams: { Offset: '0', Limit: '50' }, reqFrom: 'roi2-material-analysis-associated-product'
            });
            const total = count(stats?.TotalCount, '关联商品总数');
            const products = stats.Rows ?? (total === 0 ? [] : null);
            if (!Array.isArray(products) || products.length > total) return;
            assertAccount(products, ctx.account);
            const associatedProducts = products.slice(0, detailLimit).map(associatedProduct);
            const captured = associatedProducts.length;
            return {
                id, name, startDate, endDate, associatedProducts, total, captured, complete: captured === total,
                summary: summary(stats), collectedAt
            };
        } catch (error) {
            if (!(error instanceof DataError)) throw error;
        }
    }
    const items = [];
    let missing = 0;
    for await (const { index, value } of batches(ctx, 0, candidates.length - 1, fetchItem)) {
        if (value) items.push(value);
        if (!value || value.captured < Math.min(value.total, detailLimit)) missing++;
        ctx.progress('关联商品 ' + (index + 1) + '/' + candidates.length);
    }
    if (missing) ctx.warn('关联商品明细缺失 ' + missing + ' 项');
    return { items };
}

function display(value, fallback) {
    return (typeof value === 'string' ? value : String(fallback)).replace(/\u00b7/g, ' ');
}

function audienceValue(metric) {
    if (!Number.isFinite(metric?.Value)) return null;
    return { value: metric.Value, displayValue: display(metric.ValueStr, metric.Value) };
}

function audienceReport(stats, dimension, metric, account) {
    const totalCount = count(stats?.TotalCount, '人群分类总数');
    const rows = stats.Rows ?? (totalCount === 0 ? [] : null);
    if (!Array.isArray(rows) || rows.length !== totalCount) throw new DataError('素材人群分类不完整');
    assertAccount(rows, account);
    return {
        dimension, metric, totalCount, total: audienceValue(summary(stats)[metric]),
        rows: rows.map(row => {
            const category = row?.Dimensions?.[dimension];
            const value = audienceValue(row?.Metrics?.[metric]);
            if (typeof category?.Value !== 'string' || !value) throw new DataError('素材人群数据不完整');
            return { key: category.Value, label: display(category.ValueStr, category.Value), ...value };
        })
    };
}

async function collectAudience(ctx, template, rows) {
    const ids = [...topRows(rows).keys()];
    if (!ids.length) return {};
    const { date, startDate, endDate, concurrency, audienceScope } = ctx.job;
    const [app, pageId] = typeof template.body.refer === 'string' ? template.body.refer.split(',') : [];
    const refer = app && pageId ? [app, pageId, '7405153070042087450'].join(',') : '';
    const nextStart = Array(concurrency).fill(0);
    const reports = new Map();
    const key = q => [q.id, q.dimension, q.metric, q.StartTime, q.EndTime].join('|');

    async function fetchReport({ id, dimension, metric, StartTime, EndTime }) {
        const data = await replay(ctx, template, {
            StartTime, EndTime, refer, DataSetKey: 'roi2_video_material_analysis_crow',
            Dimensions: [dimension], Metrics: [metric], Filters: detailFilters(ctx.account, id),
            OrderBy: [{ Field: metric, Type: 2 }], reqFrom: dimension
        }, dimension);
        return audienceReport(data.StatsData, dimension, metric, ctx.account);
    }

    async function collect(queries, probe, completed = 0) {
        let next = 0;
        let found = false;
        let failed = 0;
        let fatal;
        let done = completed;
        const total = completed + queries.length;
        async function worker(_, lane) {
            while (!found && !fatal && next < queries.length) {
                const wait = nextStart[lane] - Date.now();
                if (wait > 0) await delay(ctx, wait);
                if (found || fatal || next >= queries.length) return;
                const query = queries[next++];
                nextStart[lane] = Date.now() + 300;
                try {
                    const report = await fetchReport(query);
                    reports.set(key(query), report);
                    if (probe && report.rows.some(row => row.value > 0 && [row.key, row.label]
                        .some(name => groupNames.has(name.trim().toLowerCase())))) found = true;
                } catch (error) {
                    if (!(error instanceof DataError)) {
                        fatal ??= error;
                        return;
                    }
                    failed++;
                }
                if (!probe && !fatal) ctx.progress('素材人群 ' + (++done) + '/' + total);
            }
        }
        await Promise.all(Array.from({ length: Math.min(queries.length, concurrency) }, worker));
        if (fatal) throw fatal;
        return { found, failed };
    }

    let audienceTrendEndDate;
    for (let offset = 1; offset <= 7; offset++) {
        const day = offsetDay(date, -offset);
        ctx.progress('核对 ' + day + ' 的人群明细');
        const probes = ids.map(id => ({ id, dimension: group, metric: audienceMetrics[0], ...timeRange(day) }));
        const { found, failed } = await collect(probes, true);
        if (found) {
            audienceTrendEndDate = day;
            break;
        }
        if (failed === ids.length) break;
    }

    const days = audienceTrendEndDate ? [-2, -1, 0].map(offset => offsetDay(audienceTrendEndDate, offset)) : [];
    const periods = [null, ...days].map(day => ({ date: day, items: ids.map(id => ({ id, reports: [] })) }));
    const queries = periods.flatMap(period => {
        const range = period.date ? timeRange(period.date) : timeRange(startDate, endDate);
        const dimensions = !period.date && audienceScope === 'full' ? audienceDimensions : [group];
        return period.items.flatMap(item => audienceMetrics.flatMap(metric => dimensions.map(dimension =>
            ({ item, id: item.id, dimension, metric, ...range }))));
    });
    const distinct = new Map(queries.map(q => [key(q), q]));
    const pending = [...distinct.values()].filter(q => !reports.has(key(q)));
    const { failed } = await collect(pending, false, distinct.size - pending.length);
    for (const query of queries) {
        const report = reports.get(key(query));
        if (report) query.item.reports.push(report);
    }
    if (!days.length) ctx.warn('近 7 日未找到有效人群明细');
    if (failed) ctx.warn('素材人群明细缺失 ' + failed + ' 项');
    const [{ items: audience }, ...dailyAudience] = periods;
    return { audience, ...(days.length && { audienceTrendEndDate, dailyAudience }) };
}

async function collectMaterials(context) {
    const { startDate, endDate } = context.job;
    const url = new URL(materialPath, origin);
    url.searchParams.set('aavid', context.account);
    return runReport(context, url, async (ctx, records) => {
        const template = await materialTemplate(ctx, records);
        const request = {
            ...template.body, ...timeRange(startDate, endDate),
            PageParams: { ...template.body.PageParams, Offset: 0, Limit: pageSize }, OrderBy: spendOrder
        };
        const range = await materialRange(ctx, template, request);
        const materials = { startDate, endDate, ...range };
        if (!range.rows.length) return { materials, associations: { items: [] } };
        const associations = await collectAssociations(ctx, template, range.rows);
        const metrics = Array.isArray(request.Metrics) ? request.Metrics.filter(key => trendKeys.has(key)) : [];
        const daily = await dailyMetrics(ctx, '素材', async day => {
            const { rows } = await materialRange(ctx, template, {
                ...request, ...timeRange(day), ...(metrics.includes('stat_cost_for_roi2') && { Metrics: metrics })
            });
            return rows.flatMap(row => {
                const id = row?.Dimensions?.material_id?.Value;
                return typeof id === 'string' && id ? [{ id, metrics: trendMetrics(row.Metrics) }] : [];
            });
        });
        const audience = await collectAudience(ctx, template, range.rows);
        return { materials: { ...materials, ...daily, ...audience }, associations };
    });
}

module.exports = { collectMaterials };
