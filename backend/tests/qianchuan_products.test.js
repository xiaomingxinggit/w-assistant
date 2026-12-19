const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate } = require('node:timers/promises');
const { collectMaterials } = require('../src/collector/qianchuan-browser/materials');
const { collectProducts } = require('../src/collector/qianchuan-browser/plans');
const { origin, paths, ReportError } = require('../src/collector/qianchuan-browser/network');

const account = '1234567890123456';
const keyword = '10000001';
const date = '2026-12-05';
const success = data => ({ status: 200, response: { status_code: 0, data } });
const stats = (rows, count = rows.length) => success({ StatsData: {
    TotalCount: String(count), Rows: rows, Totals: { stat_cost_for_roi2: { Value: 36.3 } }
} });

async function run(t, capture) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    let settled = false;
    const result = capture();
    result.then(() => settled = true, () => settled = true);
    for (let i = 0; !settled && i < 1000; i++) {
        await setImmediate();
        t.mock.timers.tick(100);
    }
    assert.ok(settled, 'report did not settle');
    return result;
}

function fixture(job = {}) {
    const records = [];
    const warnings = [];
    const controller = new AbortController();
    const state = { selected: true, value: keyword, account, warnings, controller };
    const page = {
        bringToFront: async () => {},
        url: () => state.url,
        async goto(url) {
            assert.ok(state.observing);
            state.url = url;
            state.open();
        },
        locator(selector) {
            return {
                first() { return this; },
                scrollIntoViewIfNeeded: async () => {},
                evaluate: async () => state.onPoint?.(selector),
                filter({ hasText }) { this.label = hasText; return this; },
                locator: page.locator,
                isVisible: () => {
                    if (selector.includes('pagination-total-text')) return !!state.total;
                    if (selector.includes('ad-name-')) return selector.includes('ad-name-1');
                    return true;
                },
                count: () => selector.includes(':checked') ? Number(state.selected) : 1,
                getAttribute: () => 'true',
                isChecked: () => state.selected,
                isDisabled: () => false,
                inputValue: () => state.value,
                textContent: () => state.total,
                fill: value => { state.value = value; },
                click() {
                    if (String(this.label).includes('商品自选')) {
                        state.selected = true;
                        state.select();
                    } else if (selector.includes('search-icon')) state.submit();
                    else if (selector.includes('clear-icon')) state.value = '';
                    else if (this.label?.test('推直播间')) state.onLive?.();
                    else if (this.label?.test('推商品')) state.onProduct?.();
                }
            };
        }
    };
    state.record = (path, body, result, replay, owner = account) => {
        const entry = {
            path, body, account: owner, sequence: records.length + 1, pageUrl: page.url(),
            url: origin + path + '?aavid=' + owner, ...result, replay
        };
        records.push(entry);
        return entry;
    };
    state.ctx = {
        page, account, keyword, shop: '测试店', signal: controller.signal,
        job: { type: 'products', date, startDate: date, endDate: date, concurrency: 10, audienceScope: 'groups', ...job },
        observe() {
            state.observing = true;
            return { records, dispose() { state.observing = false; } };
        },
        async verify() {
            if (state.account !== account) throw new ReportError('千川账户已切换');
        },
        progress() {},
        warn(message) { warnings.push(message); }
    };
    return state;
}

const group = 'user_group_label_name';
const exposure = 'product_show_count_for_audience';
const material = (id, cost, related = 1) => ({
    Dimensions: { material_id: { Value: String(id) } },
    Metrics: {
        stat_cost_for_roi2: { Value: cost }, material_related_product_cnt: { Value: related },
        video_like_count_for_roi2: { Value: 7 }
    }
});
const materialId = body => body.Filters.Conditions.find(c => c.Field === 'material_id').Values[0];

function materialsFixture(rows, job) {
    const f = fixture(job);
    const body = {
        DataSetKey: 'roi2_video_material_analysis', reqFrom: 'roi2_material_list',
        refer: 'ecp,1234567890123456,1234567890123457',
        StartTime: '2026-11-15 00:00:00', EndTime: '2026-11-21 23:59:59',
        Filters: { Conditions: [
            { Field: 'advertiser_id', Values: [account] },
            { Field: 'marketing_goal', Values: ['1'] },
            { Field: 'material_type', Values: ['3'] }
        ] },
        PageParams: { Offset: 0, Limit: 10, ExtraPageParam: true },
        Metrics: ['stat_cost_for_roi2', 'video_like_count_for_roi2']
    };
    f.main = [];
    f.crowd = [];
    f.links = [];
    f.page = ({ PageParams: { Offset, Limit } }) => stats(rows.slice(Offset, Offset + Limit), rows.length);
    f.audience = b => stats([{
        Dimensions: { [b.Dimensions[0]]: { Value: 'genz', ValueStr: 'Z世代' } },
        Metrics: { [b.Metrics[0]]: { Value: 1437, ValueStr: '1,437' } }
    }]);
    f.associations = () => stats([]);
    f.open = () => {
        f.record(paths.material, body, stats([]), (request, from) => {
            if (request.DataSetKey === 'roi2_video_material_analysis_crow') {
                f.crowd.push({ request, from });
                return f.audience(request);
            }
            if (request.DataSetKey === 'roi2_product_analysis') {
                f.links.push(request);
                return f.associations(request);
            }
            f.main.push(request);
            return f.page(request);
        });
        const invalid = () => { throw new Error('wrong template'); };
        f.record(paths.material, body, stats([]), invalid, '9876543210987654');
        f.record(paths.material, { ...body, reqFrom: 'video-filter-list' }, stats([]), invalid);
        f.record(paths.material, { ...body, Filters: { Conditions: [
            { Field: 'advertiser_id', Values: ['9876543210987654'] }, ...body.Filters.Conditions.slice(1)
        ] } }, stats([]), invalid);
    };
    return f;
}

test('materials preserve native rows, page by 100 and rank associated and audience IDs independently', async t => {
    const input = Array.from({ length: 101 }, (_, index) => material(index, index));
    input[0] = material(100, 500, 0);
    input[99] = material(99, 99, 0);
    const f = materialsFixture(input);
    f.associations = () => stats(Array.from({ length: 50 }, (_, i) => ({
        Dimensions: { qianchuan_product_id: { Value: String(i) }, qianchuan_product_name: { Value: '商品' } },
        Fields: { token: 'private-data' }
    })), 51);
    const { materials, associations } = await run(t, () => collectMaterials(f.ctx));
    assert.equal(f.observing, false);
    assert.equal(f.url, origin + '/dataV3/roi2-material-analysis?aavid=' + account);
    assert.deepEqual(f.main.map(b => b.PageParams), [
        { Offset: 0, Limit: 100, ExtraPageParam: true }, { Offset: 100, Limit: 100, ExtraPageParam: true }
    ]);
    assert.equal(f.main[0].StartTime, '2026-12-05 00:00:00');
    assert.equal(f.main[0].EndTime, '2026-12-05 23:59:59');
    assert.deepEqual(f.main[0].OrderBy, [{ Field: 'stat_cost_for_roi2', Type: 2 }]);
    assert.equal(materials.total, '101');
    assert.equal(materials.totals.stat_cost_for_roi2.Value, 36.3);
    assert.equal(materials.rows.length, 101);
    assert.deepEqual(materials.rows, input);
    assert.equal(materials.audience.length, 50);
    assert.deepEqual(materials.audience.slice(0, 2).map(i => i.id), ['100', '99']);
    assert.equal(materials.audience.at(-1).id, '51');
    assert.equal(f.crowd.length, 600);
    assert.ok(f.crowd.every(({ request, from }) => from === group && request.reqFrom === group));
    assert.equal(f.crowd[0].request.refer, 'ecp,1234567890123456,7405153070042087450');
    assert.deepEqual(materials.dailyAudience.map(day => day.date), ['2026-12-02', '2026-12-03', '2026-12-04']);
    assert.equal(associations.items.length, 50);
    assert.equal(associations.items[0].id, '100');
    assert.equal(associations.items.at(-1).id, '50');
    assert.deepEqual(f.links[0].PageParams, { Offset: '0', Limit: '50' });
    assert.equal(materialId(f.links.at(-1)), '50');
    assert.equal(associations.items[0].complete, false);
    assert.equal(associations.items[0].captured, 50);
    assert.equal(associations.items[0].associatedProducts[0].name, '商品');
    assert.doesNotMatch(JSON.stringify(associations), /private-data/);
});

test('material trends skip failed dates and probe backward to a positive recognised group', async t => {
    const f = materialsFixture([material(1, 90)], {
        startDate: '2026-12-01', endDate: '2026-12-04', audienceScope: 'full', concurrency: 2
    });
    f.page = body => {
        if (body.StartTime.startsWith('2026-12-03')) return { status: 503 };
        return stats([material(1, body.StartTime.startsWith('2026-12-04') ? 0 : 90)]);
    };
    const normal = f.audience;
    f.audience = body => body.StartTime.startsWith('2026-12-04') ? stats([]) : normal(body);
    f.associations = () => ({ status: 503 });
    const { materials, associations } = await run(t, () => collectMaterials(f.ctx));
    assert.equal(materials.rows[0].Metrics.stat_cost_for_roi2.Value, 90);
    assert.deepEqual(materials.dailyMetrics, [{
        date: '2026-12-04', items: [{ id: '1', metrics: { stat_cost_for_roi2: { Value: 0 } } }]
    }]);
    assert.equal(f.main.filter(b => b.StartTime.startsWith('2026-12-03')).length, 3);
    for (const b of f.main.slice(1)) assert.deepEqual(b.Metrics, ['stat_cost_for_roi2']);
    assert.equal(materials.audienceTrendEndDate, '2026-12-03');
    assert.equal(materials.audience[0].reports.length, 15);
    assert.deepEqual(materials.audience[0].reports[0].rows, [
        { key: 'genz', label: 'Z世代', value: 1437, displayValue: '1,437' }
    ]);
    assert.equal(f.crowd.filter(({ request: b }) => b.StartTime.startsWith('2026-12-03')
        && b.reqFrom === group && b.Metrics[0] === exposure).length, 1);
    assert.deepEqual(associations.items, []);
    assert.match(f.warnings.join(' '), /关联/);
    assert.match(f.warnings.join(' '), /单日/);
});

test('daily material retries restart the day with reduced concurrency after a changed total and a short page', async t => {
    const f = materialsFixture([material(1, 90, 0)], { startDate: '2026-12-03' });
    const normal = f.page;
    const failures = [];
    const starts = [];
    const peaks = [];
    let active = 0;
    f.ctx.log = (event, fields) => failures.push({ event, ...fields, time: Date.now() });
    f.page = async body => {
        if (!body.StartTime.startsWith(date)) return normal(body);
        const offset = body.PageParams.Offset;
        if (!offset) {
            starts.push(Date.now());
            peaks.push(0);
        }
        const attempt = starts.length;
        peaks[attempt - 1] = Math.max(peaks[attempt - 1], ++active);
        await setImmediate();
        active--;
        const total = attempt === 1 && offset === 100 ? 1173 : 1172;
        const limit = attempt === 2 && offset === 200 ? 98 : 100;
        const rows = Array.from({ length: Math.min(limit, total - offset) }, (_, i) => material(i + offset, attempt));
        return stats(rows, total);
    };
    const { materials } = await run(t, () => collectMaterials(f.ctx));
    assert.deepEqual(peaks, [10, 3, 1]);
    assert.deepEqual(failures.map(log => [
        log.event, log.date, log.page, log.attempt, log.concurrency, log.reason, log.expected, log.actual
    ]), [
        ['daily_material_failed', date, 2, 1, 10, 'total_count', 1172, 1173],
        ['daily_material_failed', date, 3, 2, 3, 'row_count', 100, 98]
    ]);
    assert.ok(starts[1] - failures[0].time >= 600 && starts[2] - failures[1].time >= 1200);
    assert.equal(f.ctx.job.concurrency, 10);
    assert.deepEqual(materials.dailyMetrics.map(day => day.date), ['2026-12-03', '2026-12-04', date]);
    const today = materials.dailyMetrics.at(-1).items;
    assert.equal(today.length, 1172);
    assert.ok(today.every((item, i) => item.id === String(i) && item.metrics.stat_cost_for_roi2.Value === 3));
    assert.deepEqual(f.warnings, []);
});

test('persistent daily material errors log only diagnostics, warn once and preserve the other dates', async t => {
    const f = materialsFixture([material(1, 90, 0)], { startDate: '2026-12-03', concurrency: 2 });
    const normal = f.page;
    const logs = [];
    let attempt = 0;
    f.ctx.log = (event, fields) => logs.push({ event, ...fields });
    const page = Array.from({ length: 100 }, (_, index) => ({ ...material(index, 1), private: 'secret-response' }));
    f.page = body => {
        if (!body.StartTime.startsWith('2026-12-04')) return normal(body);
        if (!body.PageParams.Offset) {
            attempt++;
            return stats(page, 200);
        }
        if (attempt === 1) return success({ StatsData: { Rows: page, TotalCount: 200, Offset: account } });
        if (attempt === 2) return stats(page, 200);
        return { status: 503, response: { message: 'secret-body' } };
    };
    const { materials } = await run(t, () => collectMaterials(f.ctx));
    assert.equal(f.main.filter(b => b.StartTime.startsWith('2026-12-04')).length, 6);
    assert.deepEqual(logs.map(log => [log.page, log.attempt, log.concurrency, log.reason]), [
        [2, 1, 2, 'offset'], [2, 2, 2, 'duplicate_page'], [2, 3, 1, 'query_failed']
    ]);
    assert.doesNotMatch(JSON.stringify(logs), /secret-|1234567890123456|Rows|Filters/);
    assert.equal(f.warnings.length, 1);
    assert.match(f.warnings[0], /素材 单日指标缺失 2026-12-04/);
    assert.deepEqual(materials.dailyMetrics.map(day => day.date), ['2026-12-03', date]);
    assert.equal(materials.audience[0].reports.length, 3);
});

test('stopping during daily material backoff cancels the retry and the remaining collection', async t => {
    const f = materialsFixture([material(1, 90, 0)], { startDate: '2026-12-04' });
    const normal = f.page;
    f.page = body => body.StartTime.startsWith(date) ? stats([], 1) : normal(body);
    f.ctx.log = () => { setTimeout(() => f.controller.abort(), 100); };
    await assert.rejects(run(t, () => collectMaterials(f.ctx)), { name: 'AbortError' });
    assert.equal(f.main.filter(b => b.StartTime.startsWith(date)).length, 1);
    assert.equal(f.crowd.length, 0);
    assert.equal(f.observing, false);
});

for (const [source, denied] of [
    ['HTTP 401', { status: 401 }],
    ['HTTP 403', { status: 403 }],
    ['API 401', { status: 200, response: { status_code: '401' } }],
    ['API 403', { status: 200, response: { status_code: 403 } }]
]) {
    test('daily material ' + source + ' stops before retrying or starting audience requests', async t => {
        const f = materialsFixture([material(1, 90, 0)], { startDate: '2026-12-03' });
        const normal = f.page;
        f.page = body => body.EndTime.startsWith('2026-12-03') ? denied : normal(body);
        await assert.rejects(run(t, () => collectMaterials(f.ctx)), /登录|权限/);
        assert.equal(f.main.length, 2);
        assert.equal(f.crowd.length, 0);
        assert.deepEqual(f.warnings, []);
        assert.equal(f.observing, false);
    });
}

test('a nonempty daily page without a material ID retries while empty and mixed pages remain valid', async t => {
    const f = materialsFixture([material(1, 90, 0)], { startDate: '2026-12-03' });
    const normal = f.page;
    const logs = [];
    let first = true;
    f.ctx.log = (event, fields) => logs.push({ event, ...fields });
    f.page = body => {
        if (body.EndTime.startsWith('2026-12-03')) {
            if (!first) return stats([{}, material(1, 7)]);
            first = false;
            return stats([{}]);
        }
        if (body.EndTime.startsWith('2026-12-04')) return stats([]);
        if (!body.StartTime.startsWith(date)) return normal(body);
        return body.PageParams.Offset ? stats([material(' ', 7)], 101) : stats(Array(100).fill(material(1, 2)), 101);
    };
    const { materials } = await run(t, () => collectMaterials(f.ctx));
    assert.deepEqual(logs.map(log => [log.date, log.page, log.attempt, log.reason, log.expected, log.actual]), [
        ['2026-12-03', 1, 1, 'missing_material_id', 1, 0],
        [date, 2, 1, 'missing_material_id', 1, 0],
        [date, 2, 2, 'missing_material_id', 1, 0],
        [date, 2, 3, 'missing_material_id', 1, 0]
    ]);
    assert.deepEqual(materials.dailyMetrics, [
        { date: '2026-12-03', items: [{ id: '1', metrics: { stat_cost_for_roi2: { Value: 7 } } }] },
        { date: '2026-12-04', items: [] }
    ]);
    assert.deepEqual(f.warnings, ['测试店 素材 单日指标缺失 ' + date]);
});

test('a foreign account on another daily page takes precedence over a recoverable short page', async t => {
    const f = materialsFixture([material(1, 90, 0)], { startDate: '2026-12-04' });
    const normal = f.page;
    f.page = body => {
        if (!body.StartTime.startsWith(date)) return normal(body);
        if (!body.PageParams.Offset) return stats(Array(100).fill(material(1, 10)), 201);
        if (body.PageParams.Offset === 100) return stats([], 201);
        return stats([{ Dimensions: { advertiser_id: { Value: '999' } } }], 201);
    };
    await assert.rejects(run(t, () => collectMaterials(f.ctx)), /账户/);
    assert.equal(f.main.filter(b => b.StartTime.startsWith(date)).length, 3);
    assert.equal(f.crowd.length, 0);
});

test('full audience collection reuses all 15 overlapping range reports and the anchor probe', async t => {
    const f = materialsFixture([material(1, 90, 0)], {
        audienceScope: 'full', startDate: '2026-12-04', endDate: '2026-12-04'
    });
    const { materials } = await run(t, () => collectMaterials(f.ctx));
    assert.equal(f.crowd.length, 45);
    assert.deepEqual(materials.dailyAudience.map(day => day.date), ['2026-12-02', '2026-12-03', '2026-12-04']);
    assert.deepEqual(materials.audience, materials.dailyAudience.at(-1).items);
    for (const { items } of materials.dailyAudience) {
        const reports = items[0].reports;
        assert.equal(reports.length, 15);
        for (const dimension of [group, 'age', 'gender', 'province_name', 'city_name']) {
            assert.deepEqual(reports.filter(r => r.dimension === dimension).map(r => r.metric), [
                exposure, 'total_pay_order_gmv_include_coupon_for_roi2', 'product_click_count_for_audience'
            ]);
        }
    }
});

function cityExposureFixture(respond) {
    const f = materialsFixture([material(1, 90, 0)], { audienceScope: 'full', concurrency: 1 });
    const normal = f.audience;
    f.audience = body => body.StartTime.startsWith(date) && body.reqFrom === 'city_name' && body.Metrics[0] === exposure
        ? respond(body.PageParams) : normal(body);
    return f;
}

const city = (key, label, value) => ({
    Dimensions: { city_name: { Value: key, ValueStr: label } },
    Metrics: { [exposure]: { Value: value, ValueStr: '' } }
});

test('full audience collection preserves all city pages, numeric categories and the original metric total', async t => {
    const times = [];
    const f = cityExposureFixture(page => {
        times.push(Date.now());
        if (!page) return success({ StatsData: {
            TotalCount: '5', Rows: [city(11, '北京', 10), city('12', '天津', 7)],
            Totals: [{ Metrics: { [exposure]: { Value: 30 } } }]
        } });
        if (page.Offset === 2) return success({ StatsData: {
            Rows: [city(13, '石家庄', 4), city('14', '太原', 2)], PageParams: { Offset: '2' }
        } });
        return stats([city(0, ' ', 0)], 5);
    });
    const { materials } = await run(t, () => collectMaterials(f.ctx));
    assert.deepEqual(f.crowd.filter(({ request }) => request.PageParams).map(({ request }) => request.PageParams), [
        { Offset: 2, Limit: 2 }, { Offset: 4, Limit: 2 }
    ]);
    assert.ok(times[1] - times[0] >= 300 && times[2] - times[1] >= 300);
    assert.equal(f.crowd.length, 62);
    const reports = materials.audience[0].reports;
    assert.equal(reports.length, 15);
    assert.deepEqual(materials.dailyAudience.map(day => day.items[0].reports.length), [15, 15, 15]);
    const report = reports.find(r => r.dimension === 'city_name' && r.metric === exposure);
    assert.equal(report.totalCount, 5);
    assert.deepEqual(report.total, { value: 30, displayValue: '30' });
    assert.deepEqual(report.rows.map(row => [row.key, row.label, row.value, row.displayValue]), [
        ['11', '北京', 10, '10'], ['12', '天津', 7, '7'], ['13', '石家庄', 4, '4'],
        ['14', '太原', 2, '2'], ['0', '0', 0, '0']
    ]);
    assert.deepEqual(f.warnings, []);
});

for (const [problem, second] of [
    ['a repeated category', stats([city(11, '北京', 4)], 2)],
    ['a changed category count', stats([city('12', '天津', 4)], 3)],
    ['an empty page', stats([], 2)],
    ['a stale offset', success({ StatsData: { TotalCount: '2', Rows: [city('12', '天津', 4)] }, pagination: { offset: '0' } })]
]) {
    test('audience pagination drops only the incomplete report on ' + problem, async t => {
        const f = cityExposureFixture(page => page ? second : stats([city('11', '北京', 9)], 2));
        const { materials } = await run(t, () => collectMaterials(f.ctx));
        assert.equal(f.crowd.length, 61);
        assert.equal(materials.audience[0].reports.length, 14);
        assert.ok(!materials.audience[0].reports.some(r => r.dimension === 'city_name' && r.metric === exposure));
        assert.match(f.warnings.join(' '), /素材人群明细缺失 1 项/);
    });
}

test('an audience continuation page from a different shop stops the archive', async t => {
    const foreign = city('12', '天津', 4);
    foreign.Dimensions.advertiser_id = { Value: '999' };
    const f = cityExposureFixture(page => page ? stats([foreign], 3) : stats([city('11', '北京', 9)], 2));
    await assert.rejects(run(t, () => collectMaterials(f.ctx)), /账户/);
    assert.equal(f.observing, false);
});

test('a short material page cannot replace a prior archive', async t => {
    const f = materialsFixture([]);
    f.page = b => b.PageParams.Offset ? stats([], 101) : stats(Array(100).fill(material(1, 10)), 101);
    await assert.rejects(run(t, () => collectMaterials(f.ctx)), /分页/);
    assert.equal(f.observing, false);
    assert.equal(f.crowd.length, 0);
});

test('a repeated full material page stops before audience or association collection', async t => {
    const f = materialsFixture([]);
    f.page = () => stats(Array.from({ length: 100 }, (_, index) => material(index, index)), 200);
    await assert.rejects(run(t, () => collectMaterials(f.ctx)), /分页重复/);
    assert.deepEqual(f.main.map(body => body.PageParams.Offset), [0, 100]);
    assert.equal(f.crowd.length + f.links.length, 0);
});

test('the material offset returned by the report must match the page requested', async t => {
    const f = materialsFixture(Array.from({ length: 101 }, (_, index) => ({ index })));
    const current = f.page;
    f.page = body => {
        const result = current(body);
        result.response.data.StatsData.PageParams = { Offset: '0', Limit: '100' };
        return result;
    };
    await assert.rejects(run(t, () => collectMaterials(f.ctx)), /分页/);
    assert.equal(f.main.length, 2);
});

test('a mismatched material page number cannot replace a verified empty report', async t => {
    const f = materialsFixture([]);
    f.page = () => {
        const result = stats([]);
        result.response.data.pagination = { page: 2, pageSize: 100 };
        return result;
    };
    await assert.rejects(run(t, () => collectMaterials(f.ctx)), /分页/);
});

test('material pages with duplicate IDs and distinct data preserve all rows', async t => {
    const rows = Array.from({ length: 200 }, (_, index) => material(1, index, 0));
    const f = materialsFixture(rows);
    const current = f.page;
    f.page = body => {
        const result = current(body);
        result.response.data.StatsData.PageParams = { Offset: String(body.PageParams.Offset), Limit: '100' };
        return result;
    };
    const { materials } = await run(t, () => collectMaterials(f.ctx));
    assert.deepEqual(materials.rows, rows);
    assert.equal(materials.audience.length, 1);
});

test('a store switch during an auxiliary query stops the entire report', async t => {
    const f = materialsFixture([material(1, 2)]);
    f.associations = () => { f.account = '999'; return { status: 503 }; };
    await assert.rejects(run(t, () => collectMaterials(f.ctx)), /账户/);
    assert.equal(f.crowd.length, 0);
    assert.equal(f.observing, false);
});

test('materials keep the first request when the page selects products during pointer movement', async t => {
    const f = materialsFixture([]);
    const send = f.open;
    f.open = () => {};
    f.selected = false;
    f.onPoint = () => {
        f.selected = true;
        send();
    };
    const { materials } = await run(t, () => collectMaterials(f.ctx));
    assert.equal(materials.total, '0');
    assert.equal(f.main.length, 1);
});

test('materials switch back to products when the live filter updates late', async t => {
    const f = materialsFixture([]);
    const send = f.open;
    f.open = () => {};
    f.onLive = () => { setTimeout(() => { f.selected = false; }, 450); };
    f.onPoint = () => new Promise(resolve => setTimeout(resolve, 500));
    f.onProduct = () => {
        f.selected = true;
        send();
    };
    const { materials } = await run(t, () => collectMaterials(f.ctx));
    assert.equal(materials.total, '0');
});

test('valid zero materials have no daily, audience or association requests', async t => {
    const f = materialsFixture([], { startDate: '2026-12-03' });
    const { materials, associations } = await run(t, () => collectMaterials(f.ctx));
    assert.equal(materials.total, '0');
    assert.deepEqual(materials.rows, []);
    assert.deepEqual(associations.items, []);
    assert.equal(f.main.length, 1);
    assert.equal(f.crowd.length + f.links.length, 0);
});

function plansFixture(job) {
    const f = fixture(job);
    const period = { StartTime: f.ctx.job.startDate + ' 00:00:00', EndTime: f.ctx.job.endDate + ' 23:59:59' };
    f.filter = {
        SearchFilter: { Type: 4, Keyword: keyword },
        AdFilter: { MarGoal: 1, UniPromShopFilter: { UniPromShopView: 1 }, DataTimeRange: period }
    };
    f.first = { Params: {
        ...f.filter, PageParams: { Page: 1, PageSize: 1 }, NeedRequestOptional: true
    }, UseNewChain: true };
    f.required = [];
    f.optional = [];
    f.summary = success({ totalNum: '2', totalMetrics: { metrics: { statCostForRoi2: { value: 3 } } } });
    f.plans = (page, trend = false) => success({
        adInfos: [{ id: String(page), advId: account, name: '计划 ' + page }],
        adStatsMap: { [page]: { metrics: { statCostForRoi2: { value: (trend ? 10 : 0) + page }, other: 12 } } },
        sessionId: 'private-session-' + page, pagination: { page, pageSize: 1 }, listOnlyField: page
    });
    f.details = page => success({
        adGoodsMap: { [page]: [{ id: '3840801307485143351', name: '共用商品' }] },
        adId2PairsMap: { [page]: { 1: ['test-uid'] } },
        supplementalField: page, pagination: { page, pageSize: 1 }
    });
    f.sendRequired = () => {
        const record = f.record(paths.plans, f.first, f.plans(1), body => {
            f.required.push(body);
            const { AdFilter, PageParams } = body.Params;
            return f.plans(PageParams.Page, AdFilter.DataTimeRange.StartTime !== period.StartTime);
        });
        f.record(paths.planOptional, { SessionId: 'private-session-1', ListAdsModules: [1, 2] }, f.details(1), body => {
            f.optional.push(body);
            return f.details(Number(body.SessionId.split('-').at(-1)));
        });
        f.record(paths.planOptional, { SessionID: 'wrong-session' }, success({ supplementalField: 'stale' }));
        return record;
    };
    f.open = () => {
        f.record(paths.summary, f.filter, f.summary);
        f.sendRequired();
        f.record(paths.summary, f.filter, success({ totalNum: 0 }), null, '9876543210987654');
        f.record(paths.summary, { ...f.filter, SearchFilter: { Type: 4, Keyword: 'other' } }, success({ totalNum: 0 }));
    };
    return f;
}

test('a shop change during pointer movement stops the plan click before it can submit', async t => {
    const f = plansFixture();
    f.selected = false;
    f.onPoint = () => { f.account = 'changed'; };
    f.select = () => assert.fail('selection on a different account');
    await assert.rejects(run(t, () => collectProducts(f.ctx)), /账户已切换/);
    assert.equal(f.selected, false);
});

test('plans select the current self-selection session, merge optional products and fetch only required trends', async t => {
    const f = plansFixture({ startDate: '2026-12-01', concurrency: 1 });
    f.selected = false;
    f.select = f.open;
    f.open = () => {
        f.record(paths.summary, f.filter, success({ totalNum: '0' }));
        f.record(paths.plans, f.first, success({ adInfos: [] }));
    };
    const { products } = await run(t, () => collectProducts(f.ctx));
    const url = new URL(f.url);
    assert.equal(url.pathname, '/overall-prom');
    assert.equal(url.searchParams.get('dateRange'), '2026-12-01,2026-12-05');
    assert.equal(new URLSearchParams(url.hash.slice(1)).get('searchValue'), keyword);
    assert.equal(products.date, date);
    assert.equal(products.keyword, keyword);
    assert.equal(products.startDate, '2026-12-01');
    assert.equal(products.plansChecked, 2);
    assert.equal(products.productCount, 1);
    assert.equal(products.summary.statCostForRoi2.value, 3);
    assert.equal(products.planRows[1].metrics.statCostForRoi2.value, 2);
    assert.deepEqual(products.planRows[0].pairs, { 1: ['test-uid'] });
    assert.deepEqual(products.allProducts[0].plans, [{ id: '1', name: '计划 1' }, { id: '2', name: '计划 2' }]);
    assert.deepEqual(products.listPages.map(p => [p.page, p.required.listOnlyField, p.optional.supplementalField]),
        [[1, 1, 1], [2, 2, 2]]);
    assert.doesNotMatch(JSON.stringify(products), /private-session/);
    assert.deepEqual(f.optional, [{ SessionId: 'private-session-2', SessionID: 'private-session-2', ListAdsModules: [1, 2] }]);
    assert.deepEqual(products.dailyMetrics.map(d => d.date), ['2026-12-03', '2026-12-04', date]);
    assert.deepEqual(products.dailyMetrics[0].items, [
        { id: '1', metrics: { statCostForRoi2: { value: 11 } } },
        { id: '2', metrics: { statCostForRoi2: { value: 12 } } }
    ]);
    assert.deepEqual(f.required[1].Params.AdFilter.DataTimeRange,
        { StartTime: '2026-12-03 00:00:00', EndTime: '2026-12-03 23:59:59' });
    assert.equal(f.observing, false);
});

test('successful native plan responses survive failed and stalled duplicates in the same search', async t => {
    const f = plansFixture();
    const current = f.open;
    f.open = () => {
        current();
        f.record(paths.plans, f.first, { status: 503 });
        f.record(paths.summary, f.filter, { status: 200, response: { status_code: 1 } });
        f.record(paths.planOptional, { SessionId: 'private-session-1' });
    };
    const { products } = await run(t, () => collectProducts(f.ctx));
    assert.equal(products.plansChecked, 2);
    assert.equal(products.summary.statCostForRoi2.value, 3);
    assert.equal(products.listPages[1].optional.supplementalField, 2);
});

test('a failed duplicate waits for an earlier matching first page that is still in flight', async t => {
    const f = plansFixture();
    f.open = () => {
        f.record(paths.summary, f.filter, f.summary);
        const earlier = f.sendRequired();
        earlier.status = undefined;
        earlier.response = undefined;
        f.record(paths.plans, f.first, { status: 503 });
        setTimeout(() => Object.assign(earlier, f.plans(1)), 1100);
    };
    const { products } = await run(t, () => collectProducts(f.ctx));
    assert.equal(products.plansChecked, 2);
    assert.equal(products.planRows[1].id, '2');
});

test('a successful first page before self-selection cannot hide a failure after switching', async t => {
    const f = plansFixture();
    f.selected = false;
    f.select = () => {
        f.record(paths.summary, f.filter, f.summary);
        f.record(paths.plans, f.first, { status: 503 });
    };
    await assert.rejects(run(t, () => collectProducts(f.ctx)), /503/);
    assert.equal(f.required.length, 0);
});

test('a new Douyin search ignores a delayed summary from before the mode change', async t => {
    const f = plansFixture();
    f.selected = false;
    f.value = '';
    f.open = () => {
        const old = f.record(paths.summary, f.filter);
        setTimeout(() => Object.assign(old, success({ totalNum: 0 })), 3500);
    };
    f.select = () => {};
    f.submit = () => {
        assert.equal(f.value, keyword);
        f.sendRequired();
        const current = f.record(paths.summary, f.filter);
        setTimeout(() => Object.assign(current, f.summary), 2000);
    };
    const { products } = await run(t, () => collectProducts(f.ctx));
    assert.equal(products.plansChecked, 2);
});

test('a verified empty plan list needs no optional request or trends', async t => {
    const f = plansFixture({ startDate: '2026-12-03' });
    f.open = () => {
        f.record(paths.summary, f.filter, success({ totalNum: '0' }));
        f.record(paths.plans, f.first, success({ adInfos: [] }));
    };
    const { products } = await run(t, () => collectProducts(f.ctx));
    assert.equal(products.plansChecked, 0);
    assert.deepEqual(products.planRows, []);
    assert.equal(products.listPages.length, 1);
    assert.equal(products.dailyMetrics, undefined);
});

for (const [problem, change, message] of [
    ['missing rows', data => { data.adInfos = []; }, /分页|不完整/],
    ['duplicate IDs', data => { data.adInfos[0].id = '1'; }, /重复/],
    ['a foreign account', data => { data.adInfos[0].advId = '999'; }, /账户/],
    ['a mismatched page number', data => { data.pagination.page = 1; }, /分页|不完整/]
]) {
    test('the main plan list rejects ' + problem, async t => {
        const f = plansFixture();
        const valid = f.plans;
        f.plans = page => {
            const response = valid(page);
            if (page === 2) change(response.response.data);
            return response;
        };
        await assert.rejects(run(t, () => collectProducts(f.ctx)), message);
        assert.equal(f.observing, false);
    });
}

test('a missing summary can use the visible total only if the first page IDs match the table', async t => {
    const f = plansFixture();
    f.summary = undefined;
    f.total = '共 2 条记录';
    const { products } = await run(t, () => collectProducts(f.ctx));
    assert.equal(products.plansChecked, 2);
    assert.deepEqual(products.summary, {});
});

test('an unconfirmed summary cannot turn into an empty report', async t => {
    const f = plansFixture();
    f.summary = undefined;
    f.total = '共 0 条记录';
    f.plans = () => success({ adInfos: [] });
    await assert.rejects(run(t, () => collectProducts(f.ctx)), /汇总/);
});

test('stopping a pending plan search releases the observer without replaying', async t => {
    const f = plansFixture();
    f.open = () => { setTimeout(() => f.controller.abort(), 500); };
    await assert.rejects(run(t, () => collectProducts(f.ctx)), { name: 'AbortError' });
    assert.equal(f.observing, false);
    assert.equal(f.required.length + f.optional.length, 0);
});

test('a stale hidden plan query from a previous route cannot replace the current summary', async t => {
    const f = plansFixture();
    const current = f.open;
    f.open = () => {
        current();
        const stale = f.record(paths.summary, f.filter, success({ totalNum: '0' }));
        stale.pageUrl = origin + '/other?aavid=' + account;
    };
    const { products } = await run(t, () => collectProducts(f.ctx));
    assert.equal(products.plansChecked, 2);
});

test('a manual change to the selected Douyin search during pagination stops the archive', async t => {
    const f = plansFixture();
    const valid = f.plans;
    f.plans = page => {
        if (page === 2) f.value = '999';
        return valid(page);
    };
    await assert.rejects(run(t, () => collectProducts(f.ctx)), /抖音号/);
    assert.equal(f.optional.length, 0);
});

test('a manual navigation to a different report interrupts a pending material query', async t => {
    const f = materialsFixture([]);
    f.page = () => {
        f.url = origin + '/overall-prom?aavid=' + account;
        return stats([]);
    };
    await assert.rejects(run(t, () => collectMaterials(f.ctx)), /页面/);
});

test('a supplemental plan response from another session is rejected even with a matching request', async t => {
    const f = plansFixture();
    f.details = () => success({ sessionId: 'another-session' });
    await assert.rejects(run(t, () => collectProducts(f.ctx)), /会话/);
});

test('a slow audience request leaves the second worker free without changing report order', async t => {
    const f = materialsFixture([material(1, 1, 0)], { concurrency: 2 });
    const respond = f.audience;
    let active = 0;
    let peak = 0;
    let continued = false;
    let slowPending = false;
    f.audience = async body => {
        active++;
        peak = Math.max(peak, active);
        if (body.StartTime.startsWith(date) && body.Metrics[0] === exposure) {
            slowPending = true;
            await new Promise(resolve => setTimeout(resolve, 1500));
            slowPending = false;
        } else if (body.Metrics[0] === 'product_click_count_for_audience' && slowPending) continued = true;
        active--;
        return respond(body);
    };
    const { materials } = await run(t, () => collectMaterials(f.ctx));
    assert.equal(peak, 2);
    assert.equal(continued, true);
    assert.deepEqual(materials.audience[0].reports.map(r => r.metric), [
        exposure, 'total_pay_order_gmv_include_coupon_for_roi2', 'product_click_count_for_audience'
    ]);
});
