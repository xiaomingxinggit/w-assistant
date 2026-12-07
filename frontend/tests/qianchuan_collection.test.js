const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.resolve(__dirname, '../src/douyin_sentinel.user.js'), 'utf8');
const entry = "    if ([materialPage, productPage].includes(location.pathname)) installCapture();";
const instrumented = source.replace(entry, `
    if (globalThis.queueStubs) {
        collectMaterials = queueStubs.collectMaterials;
        collectProducts = queueStubs.collectProducts;
        showStatus = queueStubs.showStatus;
    }
    globalThis.qianchuan = {
        archiveKey, buildPage, planFilter,
        paths, collectMaterials, collectProducts, archiveAssociation,
        query, record, records, readJob, writeJob, run, clearQianchuanCache, page: window
    };
    ${entry}`);

const origin = 'https://qianchuan.jinritemai.com';
const account = '1234567890123456';
const shop = 'chikoku鞋类旗舰店';
const date = '2026-12-05';
const keyword = '测试抖音号';
const job = { id: 'test', type: 'products', date };

function setup(dom = {}, globals = {}, initialJob = job) {
    const storage = new Map();
    const location = new URL(`${origin}/overall-prom?aavid=${account}`);
    const { window: windowOverrides, ...otherGlobals } = globals;
    const context = {
        URL, URLSearchParams, Request, AbortSignal, location,
        window: { location, Request, AbortSignal, XMLHttpRequest: class {}, fetch: () => Promise.resolve(), ...windowOverrides },
        sessionStorage: {
            getItem: (key) => storage.get(key),
            setItem: (key, value) => storage.set(key, value),
            removeItem: (key) => storage.delete(key)
        },
        document: { readyState: 'loading', addEventListener() {}, ...dom },
        GM_getValue: (_key, fallback) => fallback,
        setTimeout,
        ...otherGlobals
    };
    vm.runInNewContext(instrumented, context, { filename: 'douyin_sentinel.user.js' });
    if (initialJob) context.qianchuan.writeJob({ ...initialJob });
    return context.qianchuan;
}

const plain = (data) => JSON.parse(JSON.stringify(data));

test('keeps archive keys distinct by reporting date and Douyin query', () => {
    const qc = setup();
    assert.notEqual(qc.archiveKey('materials', shop, date), qc.archiveKey('materials', shop, '2026-12-04'));
    assert.notEqual(qc.archiveKey('products', shop, date, keyword), qc.archiveKey('products', shop, date, '另一抖音号'));
});

function cacheFixture() {
    const values = new Map();
    const uploads = [];
    const globals = {
        crypto: { randomUUID: () => 'cache-after-clear' },
        GM_getValue: (key, fallback) => values.get(key) ?? fallback,
        GM_setValue: (key, value) => values.set(key, value),
        GM_listValues: () => [...values.keys()],
        GM_deleteValue: (key) => values.delete(key),
        GM_xmlhttpRequest(options) {
            uploads.push(JSON.parse(options.data));
            options.onload({ status: 200 });
        }
    };
    return {
        values,
        uploads,
        openTab(initialJob) {
            return setup({ querySelectorAll: () => [element(shop)] }, globals, initialJob);
        }
    };
}

test('clears Qianchuan archives across kinds, dates and shops while preserving settings', async () => {
    const { values, uploads, openTab } = cacheFixture();
    const qc = openTab(job);
    const archives = [
        qc.archiveKey('materials', shop, date),
        qc.archiveKey('products', shop, '2026-12-04', keyword),
        qc.archiveKey('associations', 'chikoku官方旗舰店', '2026-12-03')
    ];
    const settings = [
        ['xiaozhushou:qianchuan:v1:settings', { startDate: date }],
        ['qianchuanPanelPos:toggle', { left: 12, top: 34 }],
        ['qianchuanPanelPos:panel', { left: 56, top: 78 }],
        ['backend_url', 'http://127.0.0.1:28888'],
        [qc.archiveKey('unrelated', shop, date), { keep: true }],
        [JSON.stringify(['other:v1', 'materials', shop, date, '']), { keep: true }]
    ];
    for (const [key, value] of settings) values.set(key, value);
    for (const key of archives) values.set(key, { rows: [] });
    respond(qc, 'summary', {}, { totalNum: '0' });
    assert.equal(qc.records.length, 1);

    assert.equal(await qc.clearQianchuanCache(), archives.length);

    assert.equal(qc.readJob(), null);
    assert.equal(qc.records.length, 0);
    assert.equal(uploads.length, 0);
    for (const key of archives) assert.equal(values.has(key), false);
    for (const [key, value] of settings) assert.deepEqual(values.get(key), value);
});

test('clearing Qianchuan cache rejects pending work in another tab and accepts fresh captures', async () => {
    const { values, uploads, openTab } = cacheFixture();
    const active = openTab(job);
    const clearing = openTab(null);
    const body = {
        DataSetKey: 'roi2_product_analysis', reqFrom: 'roi2-material-analysis-associated-product',
        StartTime: date + ' 00:00:00', EndTime: date + ' 23:59:59',
        Filters: { Conditions: [
            { Field: 'advertiser_id', Values: [account] }, { Field: 'marketing_goal', Values: ['1'] },
            { Field: 'material_type', Values: ['3'] }, { Field: 'material_id', Values: ['7700000000000000001'] }
        ] },
        PageParams: { Offset: '0', Limit: '1' }
    };
    const url = `${origin}${active.paths.material}?aavid=${account}`;
    const response = { status_code: 0, data: { StatsData: { TotalCount: '0', Rows: [] } } };
    const pendingAssociation = active.query('POST', url, JSON.stringify(body));
    const pendingSummary = active.query('POST', `${origin}${active.paths.summary}?aavid=${account}`, '{}');
    const previousJob = active.readJob();
    assert.ok(pendingAssociation.association);
    assert.ok(pendingSummary);

    await clearing.clearQianchuanCache();
    active.record(pendingAssociation, 200, response);
    active.record(pendingSummary, 200, response);
    await new Promise(setImmediate);

    const archive = active.archiveKey('associations', shop, date);
    assert.equal(active.readJob(), null);
    assert.equal(active.records.length, 0);
    assert.equal(values.has(archive), false);
    assert.equal(uploads.length, 0);
    active.writeJob(previousJob);
    assert.equal(active.readJob(), null);

    const freshJob = { ...job, id: 'after-clear' };
    active.writeJob(freshJob);
    assert.equal(active.readJob().id, freshJob.id);
    active.record(active.query('POST', url, JSON.stringify(body)), 200, response);
    await new Promise(setImmediate);
    assert.equal(values.has(archive), true);
    assert.equal(uploads.length, 1);
});

test('opens plans filtered by Douyin account and scopes the response to the same day and account filter', () => {
    const qc = setup();
    const url = qc.buildPage(job, account, keyword);
    const params = new URLSearchParams(url.hash.slice(2));
    assert.equal(url.searchParams.get('dateRange'), `${date},${date}`);
    assert.equal(params.get('searchValue'), keyword);
    assert.equal(params.get('searchOption'), '4');
    assert.equal(params.has('productId'), false);
    const request = {
        SearchFilter: { Type: 4, Keyword: keyword },
        AdFilter: {
            MarGoal: 1,
            UniPromShopFilter: { UniPromShopView: 1 },
            DataTimeRange: { StartTime: date + ' 00:00:00', EndTime: date + ' 23:59:59' }
        }
    };
    assert.equal(qc.planFilter(request, job, keyword), true);
    assert.equal(qc.planFilter(request, job, '另一个抖音号'), false);
    assert.equal(qc.planFilter({ ...request, SearchFilter: { ...request.SearchFilter, Type: 1 } }, job, keyword), false);
    assert.equal(qc.planFilter({
        ...request, AdFilter: { ...request.AdFilter, UniPromShopFilter: { UniPromShopView: 2 } }
    }, job, keyword), false);
});

function element(textContent = '', properties = {}) {
    return { textContent, getClientRects: () => [1], ...properties };
}

function mountQianchuanPanel(positions = new Map()) {
    const nodes = new Map();
    const timers = [];
    function pointerTarget() {
        const listeners = new Map();
        const captured = new Set();
        return {
            addEventListener: (type, listener) => listeners.set(type, listener),
            setPointerCapture: (id) => captured.add(id),
            releasePointerCapture: (id) => captured.delete(id),
            hasPointerCapture: (id) => captured.has(id),
            dispatchPointer(type, event) {
                listeners.get(type)({ pointerId: 1, isPrimary: true, button: 0, preventDefault() {}, ...event });
            }
        };
    }
    function positioned(left, top, width, height) {
        return {
            style: {},
            getBoundingClientRect() {
                return { left: parseFloat(this.style.left) || left, top: parseFloat(this.style.top) || top, width, height };
            }
        };
    }
    const panel = { ...positioned(760, 20, 420, 400), hidden: true };
    const toggle = { ...pointerTarget(), setAttribute() {}, focus() {}, closest: () => toggle };
    const header = pointerTarget();
    const shortcut = {
        attributes: new Map(),
        setAttribute(name, value) { this.attributes.set(name, value); }
    };
    const selectors = {
        '.wrap': panel,
        '.toggle': toggle,
        '.results': { append() {}, replaceChildren() {} },
        '.shortcut-btn': shortcut,
        header
    };
    const root = {
        querySelector: (selector) => selectors[selector] ?? null,
        querySelectorAll: () => [],
        getElementById(id) {
            if (!nodes.has(id)) nodes.set(id, {});
            return nodes.get(id);
        }
    };
    const host = { ...positioned(1060, 68, 120, 38), attachShadow: () => root };
    setup({
        readyState: 'complete',
        body: { append() {} },
        createElement: (tag) => tag === 'div' && !host.id ? host : { append() {} }
    }, {
        Date: class extends Date {
            constructor(...args) { super(...(args.length ? args : ['2026-12-04T16:30:00Z'])); }
        },
        window: { innerWidth: 1200, innerHeight: 900, addEventListener() {} },
        GM_getValue: (key, fallback) => positions.get(key) ?? fallback,
        GM_setValue: (key, value) => positions.set(key, plain(value)),
        setTimeout(callback, delay) {
            if (delay === 0) timers.push(callback);
        }
    }, null);
    return { nodes, host, panel, toggle, header, positions, timers, shortcut, markup: root.innerHTML };
}

test('defaults to the three days ending on the archive date and can restore that range', () => {
    const { nodes, shortcut, markup } = mountQianchuanPanel();
    const archiveDate = nodes.get('archiveDate');
    const startDate = nodes.get('startDate');
    const endDate = nodes.get('endDate');
    assert.match(markup, />\s*近3天\s*<\/button>/);
    assert.doesNotMatch(markup, />\s*当天\s*<\/button>/);
    assert.equal(archiveDate.value, date);
    assert.equal(startDate.value, '2026-12-03');
    assert.equal(endDate.value, date);
    assert.equal(shortcut.attributes.get('aria-pressed'), 'true');

    archiveDate.value = '2026-12-01';
    archiveDate.onchange();
    assert.equal(startDate.value, '2026-11-29');
    assert.equal(endDate.value, archiveDate.value);
    assert.equal(endDate.max, archiveDate.value);

    nodes.get('concurrency').validity = { valid: true };
    startDate.value = '2026-11-30';
    startDate.onchange();
    assert.equal(shortcut.attributes.get('aria-pressed'), 'false');
    shortcut.onclick();
    assert.equal(startDate.value, '2026-11-29');
    assert.equal(endDate.value, archiveDate.value);
    assert.equal(shortcut.attributes.get('aria-pressed'), 'true');
});

test('drags and restores the floating button and panel while preserving the close action', () => {
    const { nodes, host, panel, toggle, header, positions, timers } = mountQianchuanPanel();
    const close = nodes.get('close');
    close.closest = () => close;
    const drag = (handle, target, x, y) => {
        handle.dispatchPointer('pointerdown', { target, clientX: x, clientY: y });
        handle.dispatchPointer('pointermove', { target, clientX: x - 65, clientY: y + 80 });
        handle.dispatchPointer('pointerup', { target, clientX: x - 65, clientY: y + 80 });
    };

    drag(toggle, toggle, 1110, 76);
    assert.equal(host.style.left, '995px');
    assert.deepEqual(positions.get('qianchuanPanelPos:toggle'), { left: 995, top: 148 });
    toggle.onclick({ detail: 1 });
    assert.equal(panel.hidden, true);
    for (const callback of timers) callback();
    toggle.onclick({ detail: 1 });
    assert.equal(panel.hidden, false);

    drag(header, close, 1165, 36);
    assert.equal(panel.style.left, undefined);
    close.onclick();
    assert.equal(panel.hidden, true);

    toggle.onclick({ detail: 1 });
    drag(header, { closest: () => null }, 830, 36);
    assert.equal(panel.style.left, '695px');
    assert.deepEqual(positions.get('qianchuanPanelPos:panel'), { left: 695, top: 100 });

    const remounted = mountQianchuanPanel(positions);
    remounted.toggle.onclick({ detail: 1 });
    assert.equal(remounted.host.style.left, '995px');
    assert.equal(remounted.panel.style.left, '695px');
});

function respond(qc, route, body, data) {
    const endpoint = `${origin}${qc.paths[route]}?aavid=${account}`;
    qc.record(qc.query('POST', endpoint, JSON.stringify(body)), 200, { status_code: 0, data });
}

function materialResponse(rows, totals, offset, limit) {
    return { status_code: 0, data: { StatsData: {
        TotalCount: String(rows.length), Totals: totals, Rows: rows.slice(offset, offset + limit)
    } } };
}

function materialHarness(rows, {
    failedOffset, xhr, archiveDay = date, startDate = date, endDate = date, metrics, rowsByDay = {}, failedDay
} = {}) {
    const calls = [];
    const totals = { stat_cost_for_roi2: { Value: 36.3, ValueStr: '36.30', Unit: '元' }, Unknown: null };
    const selects = {
        '[role=tab]': [element('视频素材', { getAttribute: () => 'true' })],
        label: [element('推商品', { querySelector: () => ({ checked: true }) })],
        '.qc-navigator-account .shop-name:not(.gray)': [element(shop)]
    };
    const qc = setup({ querySelectorAll: (selector) => selects[selector] || [] }, {
        window: {
            ...(xhr ? { XMLHttpRequest: xhr } : {}),
            async fetch(input, options) {
                const request = new Request(input, options);
                const body = await request.json();
                calls.push({ receiver: this, request, body });
                const { Offset: offset, Limit: limit } = body.PageParams;
                const day = body.StartTime.slice(0, 10);
                const isSingleDay = day === body.EndTime.slice(0, 10);
                if (limit === 100 && (offset === failedOffset || (isSingleDay && day === failedDay))) {
                    return new Response(null, { status: 503 });
                }
                const data = isSingleDay ? rowsByDay[day] ?? rows : rows;
                return Response.json(materialResponse(data, totals, offset, limit));
            }
        }
    });
    const materialJob = { ...job, type: 'materials', date: archiveDay, startDate, endDate };
    qc.writeJob(materialJob);
    const template = {
        DataSetKey: 'roi2_video_material_analysis', reqFrom: 'roi2_material_list',
        StartTime: '2026-11-15 00:00:00', EndTime: '2026-11-21 23:59:59',
        Filters: { Conditions: [
            { Field: 'advertiser_id', Values: [account] },
            { Field: 'marketing_goal', Values: ['1'] },
            { Field: 'material_type', Values: ['3'] }
        ] },
        PageParams: { Offset: 0, Limit: 10, ExtraPageParam: true },
        OrderBy: [{ Field: 'product_show_count_for_roi2', Type: 2 }],
        Fields: ['material_id', 'stat_cost_for_roi2'],
        ...(metrics ? { Metrics: metrics } : {})
    };
    const endpoint = `${origin}${qc.paths.material}`;
    const capture = (body = template, urlAccount = account) => qc.page.fetch(new Request(`${endpoint}?aavid=${urlAccount}`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Template-Test': 'preserve' }, body: JSON.stringify(body)
    }));
    return { page: qc.page, records: qc.records, endpoint, calls, capture, template, totals,
        collect: () => qc.collectMaterials(materialJob, shop, account) };
}

test('replays all material pages for the selected day and preserves raw row order', async () => {
    const rows = Array.from({ length: 205 }, (_, index) => ({
        Dimensions: { material_id: { Value: String(7700000000000000001n + BigInt(index)) } },
        Metrics: { stat_cost_for_roi2: { Value: index, ValueStr: String(index) } },
        Extra: { index }
    }));
    rows[100].Dimensions.material_id = rows[0].Dimensions.material_id;
    rows[204] = { Extra: { index: 204, isMissingMaterialId: true } };
    const { page, calls, capture, template, totals, collect } = materialHarness(rows);
    const first = await capture();
    assert.equal((await first.json()).data.StatsData.Rows.length, 10);
    await capture({ ...template, reqFrom: 'video-filter-list' });
    await capture(template, '9876543210987654');
    await capture({ ...template, Filters: { Conditions: [
        { Field: 'advertiser_id', Values: ['9876543210987654'] },
        ...template.Filters.Conditions.slice(1)
    ] } });

    const materials = await collect();
    const replayCalls = calls.slice(4);
    assert.deepEqual(replayCalls.map(({ body }) => body.PageParams.Offset), [0, 100, 200]);
    for (const { receiver, request, body } of replayCalls) {
        assert.equal(receiver, page);
        assert.equal(request.credentials, 'include');
        assert.equal(request.headers.get('X-Template-Test'), 'preserve');
        assert.equal(new URL(request.url).searchParams.get('aavid'), account);
        assert.deepEqual(body, {
            ...template,
            StartTime: date + ' 00:00:00', EndTime: date + ' 23:59:59',
            PageParams: { ...template.PageParams, Offset: body.PageParams.Offset, Limit: 100 },
            OrderBy: [{ Field: 'stat_cost_for_roi2', Type: 2 }]
        });
    }
    assert.equal(materials.startDate, date);
    assert.equal(materials.endDate, date);
    assert.equal(materials.dailyMetrics, undefined);
    assert.equal(materials.total, '205');
    assert.deepEqual(plain(materials.totals), totals);
    assert.equal(materials.rows.length, rows.length);
    for (const [index, row] of rows.entries()) {
        assert.deepEqual(plain(materials.rows[index]), row, `raw row ${index}`);
    }
});

test('replays the selected historical material range and accepts an empty result', async () => {
    const startDate = '2026-11-29';
    const endDate = '2026-12-02';
    const { calls, capture, collect } = materialHarness([], {
        archiveDay: '2026-12-03', startDate, endDate
    });
    await capture();
    const materials = await collect();
    assert.equal(materials.startDate, startDate);
    assert.equal(materials.endDate, endDate);
    assert.equal(materials.rows.length, 0);
    assert.equal(calls[1].body.StartTime, startDate + ' 00:00:00');
    assert.equal(calls[1].body.EndTime, endDate + ' 23:59:59');
});

test('archives exact daily material trend metrics within the selected range and skips a failed day', async () => {
    const dailyFields = [
        'stat_cost_for_roi2', 'total_pay_order_gmv_for_roi2', 'product_click_count_for_roi2', 'product_show_count_for_roi2'
    ];
    const id = '7700000000000000001';
    const row = (cost) => ({
        Dimensions: { material_id: { Value: id } },
        Metrics: { stat_cost_for_roi2: { Value: cost }, video_like_count_for_roi2: { Value: 7 } }
    });
    const { calls, capture, collect } = materialHarness([row(90)], {
        startDate: '2026-12-01', endDate: '2026-12-04', metrics: [...dailyFields, 'video_like_count_for_roi2'],
        rowsByDay: { '2026-12-04': [row(12)] }, failedDay: '2026-12-03'
    });
    await capture();
    const result = plain(await collect());
    assert.equal(result.rows[0].Metrics.stat_cost_for_roi2.Value, 90);
    assert.deepEqual(result.dailyMetrics, [{
        date: '2026-12-04', items: [{ id, metrics: { stat_cost_for_roi2: { Value: 12 } } }]
    }]);
    assert.deepEqual(calls.slice(2).map(({ body }) => [body.StartTime, body.EndTime, body.Metrics]), [
        ['2026-12-03 00:00:00', '2026-12-03 23:59:59', dailyFields],
        ['2026-12-04 00:00:00', '2026-12-04 23:59:59', dailyFields]
    ]);
});

test('stops a material capture when a replay page fails', async () => {
    const { calls, capture, collect } = materialHarness(Array.from({ length: 205 }, () => ({})), { failedOffset: 100 });
    await capture();
    await assert.rejects(collect(), /503/);
    assert.deepEqual(calls.slice(1).map(({ body }) => body.PageParams.Offset), [0, 100]);
});

test('replays native material XHR with its headers and credentials without recording replay responses', async () => {
    const rows = Array.from({ length: 101 }, (_, index) => ({ raw: index }));
    const requests = [];
    class MockXhr extends EventTarget {
        headers = [];

        open(method, url, async) {
            this.opened = { method, url, async };
        }

        setRequestHeader(name, value) {
            this.headers.push([name, value]);
        }

        send(body) {
            const { Offset: offset, Limit: limit } = JSON.parse(body).PageParams;
            requests.push({ ...this.opened, headers: this.headers, withCredentials: this.withCredentials, offset, limit });
            this.status = 200;
            this.responseText = JSON.stringify(materialResponse(rows, {}, offset, limit));
            this.dispatchEvent(new Event('loadend'));
        }
    }
    const { page, records, endpoint, template, collect } = materialHarness(rows, { xhr: MockXhr });
    const url = `${endpoint}?aavid=${account}`;
    const headers = [['Content-Type', 'application/json'], ['X-Template-Test', 'preserve']];
    const native = new page.XMLHttpRequest();
    native.open('POST', url, true);
    native.withCredentials = true;
    for (const [name, value] of headers) native.setRequestHeader(name, value);
    native.send(JSON.stringify(template));
    assert.equal(records.length, 1);

    const result = await collect();
    assert.deepEqual(plain(result.rows), rows);
    assert.deepEqual(requests.slice(1), [0, 100].map((offset) => ({
        method: 'POST', url, async: true, headers, withCredentials: true, offset, limit: 100
    })));
    assert.equal(records.length, 1);
});

test('syncs observed native association pages with an explicit date range and no credential or image URLs', async () => {
    const archives = new Map();
    const posted = [];
    const qc = setup({
        querySelectorAll: () => [element(shop)]
    }, {
        GM_getValue: (key, fallback) => archives.get(key) ?? fallback,
        GM_setValue: (key, value) => archives.set(key, value),
        GM_xmlhttpRequest: (options) => {
            assert.equal(options.url, 'http://127.0.0.1:28888/api/qianchuan/snapshots');
            assert.equal(options.anonymous, true);
            posted.push(JSON.parse(options.data));
            options.onload({ status: 200 });
        }
    });
    const body = {
        DataSetKey: 'roi2_product_analysis', reqFrom: 'roi2-material-analysis-associated-product',
        StartTime: '2026-12-01 00:00:00', EndTime: date + ' 23:59:59',
        Filters: { Conditions: [
            { Field: 'advertiser_id', Values: [account] }, { Field: 'marketing_goal', Values: ['1'] },
            { Field: 'material_type', Values: ['3'] }, { Field: 'material_id', Values: ['7700000000000000001'] }
        ] },
        PageParams: { Offset: '0', Limit: '1' }
    };
    const url = new URL(qc.paths.material, origin);
    url.searchParams.set('aavid', account);
    for (const offset of [0, 1]) {
        body.PageParams.Offset = String(offset);
        const info = qc.query('POST', url, JSON.stringify(body));
        assert.ok(info.association);
        await qc.archiveAssociation(info, { data: { StatsData: {
            TotalCount: '2',
            Rows: [{
                Dimensions: {
                    qianchuan_product_id: { Value: `384080130748514335${offset}` },
                    qianchuan_product_name: { Value: '商品' },
                    qianchuan_product_image: { Value: 'https://example.com/item.jpg?msToken=do-not-keep' }
                },
                Metrics: { stat_cost_for_roi2: { Value: 6.25, ValueStr: '6.25' } },
                Fields: { sessionId: 'do-not-keep' }
            }]
        } } });
    }
    assert.equal(posted[0].kind, 'associations');
    assert.equal(posted[0].data.items[0].complete, false);
    assert.equal(posted[1].data.items[0].complete, true);
    assert.equal(posted[1].data.items[0].startDate, '2026-12-01');
    assert.equal(posted[1].data.items[0].endDate, date);
    assert.equal(posted[1].data.items[0].associatedProducts[1].id, '3840801307485143351');
    assert.equal(posted[1].data.items[0].associatedProducts[1].metrics.stat_cost_for_roi2.Value, 6.25);
    assert.doesNotMatch(JSON.stringify(posted), /do-not-keep|example\.com/);
});

async function capturePlanSearch({
    startManaged = false, resetSearch = false, empty = false, failedPage,
    delayedResponses = {}, stalledResponse, firstPageOnSearch = false,
    modeReset = false, modeBlocked = false, visibleTotal, visibleRows = [], sdkCapture, trend = false, failedTrendDay
} = {}) {
    const startDate = trend ? '2026-12-01' : date;
    const planJob = { ...job, startDate, endDate: date };
    const trendDates = ['2026-12-03', '2026-12-04', '2026-12-05'];
    const from = startDate + ' 00:00:00';
    const to = date + ' 23:59:59';
    const total = empty ? '0' : '2';
    const product = { id: '3840801307485143351', name: '共用商品' };
    const headers = [['Content-Type', 'application/json'], ['X-Template-Test', 'preserve']];
    const requests = [];
    let selectionClicks = 0;
    let searchOptionsOpen = false;
    let searchByDouyin = !resetSearch;
    let searchOptionClicks = 0;
    let magnifierClicks = 0;
    const submittedKeywords = [];
    const submitSearch = () => {
        submittedKeywords.push(nativeSearch.value);
        if (firstPageOnSearch) sendFirstPage();
        else initialPlans();
    };
    const nativeSearch = element('', {
        value: resetSearch || firstPageOnSearch ? '' : keyword,
        dispatchEvent(event) {
            if (event.type !== 'keydown') return;
            assert.equal(event.key, 'Enter');
            assert.equal(sdkCapture, undefined, 'Use the native magnifier when present');
            submitSearch();
        }
    });
    const magnifier = element('', { click() { magnifierClicks++; submitSearch(); } });
    const clearSearch = element('', { click() { nativeSearch.value = ''; } });
    const selfSelected = {
        checked: !startManaged,
        click() {
            selectionClicks++;
            if (modeBlocked) return;
            if (resetSearch) {
                selfSelected.checked = true;
                return;
            }
            const select = () => {
                selfSelected.checked = true;
                initialPlans();
            };
            if (useTestClock) schedule(5, select);
            else setTimeout(select, 5);
        }
    };
    const selfSelection = element('商品自选', {
        querySelector: (selector) => selector === 'input[type="radio"]' ? selfSelected : null,
        click: () => selfSelected.click()
    });
    let time = 0;
    const scheduledEvents = [];
    function schedule(delay, finish) {
        scheduledEvents.push({ at: time + delay, finish });
        scheduledEvents.sort((a, b) => a.at - b.at);
    }
    class NativeEvent {
        constructor(type, options) {
            Object.assign(this, options, { type });
        }
    }
    const useTestClock = resetSearch || Object.keys(delayedResponses).length || stalledResponse || modeReset || modeBlocked || sdkCapture || trend;
    const nativeSearchEnvironment = useTestClock ? {
        Date: class extends Date { static now() { return time; } },
        setTimeout(callback, delay) {
            if (callback.name === 'mountPanel') return;
            queueMicrotask(() => {
                time += delay;
                while (scheduledEvents[0]?.at <= time) scheduledEvents.shift().finish();
                callback();
            });
        },
        Event: NativeEvent, MouseEvent: NativeEvent, KeyboardEvent: NativeEvent
    } : {};
    const dateFilter = { StartTime: from, EndTime: to };
    const filter = {
        SearchFilter: { Type: 4, Keyword: keyword },
        AdFilter: { MarGoal: 1, UniPromShopFilter: { UniPromShopView: 1 }, ...(trend ? { DataTimeRange: dateFilter } : dateFilter) }
    };
    const requiredBody = (page, trendDay) => ({
        Params: {
            ...filter,
            AdFilter: trendDay ? {
                ...filter.AdFilter, DataTimeRange: { StartTime: trendDay + ' 00:00:00', EndTime: trendDay + ' 23:59:59' }
            } : filter.AdFilter,
            PageParams: { Page: page, PageSize: 1 }, NeedRequestOptional: true
        },
        UseNewChain: true
    });
    const sessionId = (page) => `private-session-${page}`;
    const optionalBody = (page) => ({ SessionId: sessionId(page), SessionID: sessionId(page), ListAdsModules: [1, 2] });
    class MockXhr extends EventTarget {
        headers = [];

        open(method, url, async) {
            this.opened = { method, url, async };
        }

        setRequestHeader(name, value) {
            this.headers.push([name, value]);
        }

        send(raw) {
            const body = JSON.parse(raw);
            const url = new URL(this.opened.url);
            const route = {
                [qc.paths.summary]: 'summary', [qc.paths.plans]: 'required', [qc.paths.planOptional]: 'optional'
            }[url.pathname];
            assert.ok(route, `unexpected list endpoint ${url.pathname}`);
            const optional = route === 'optional';
            const summary = route === 'summary';
            assert.equal(url.searchParams.get('aavid'), account);
            assert.equal(this.opened.method, 'POST');
            assert.equal(this.opened.async, true);
            assert.equal(this.withCredentials, true);
            assert.deepEqual(this.headers, headers);
            const page = summary ? 1 : optional ? Number(body.SessionId.split('-').at(-1)) : body.Params.PageParams.Page;
            const requestStart = body.Params?.AdFilter?.DataTimeRange?.StartTime;
            const trendDay = trend && route === 'required' && requestStart !== from ? requestStart.slice(0, 10) : undefined;
            if (trendDay) assert.ok(trendDates.includes(trendDay));
            assert.deepEqual(body, summary ? filter : optional ? optionalBody(page) : requiredBody(page, trendDay));
            assert.ok(page === 1 || !empty && page === 2, `unexpected list page ${page}`);
            requests.push(trendDay ? ['daily', page, trendDay] : [route, page]);
            if (page === 1 && stalledResponse === route) return;
            const id = String(page);
            const pagination = { page, pageSize: 1 };
            const pageMetrics = trendDay ? {
                statCostForRoi2: { value: 10 + page }, totalPayOrderGmvForRoi2: { value: 20 + page },
                ignoredMetric: { value: 40 }
            } : { statCostForRoi2: { value: page, valueStr: `${page}.00` } };
            const data = summary ? {
                totalNum: modeReset && !selectionClicks ? '1' : total,
                totalMetrics: { metrics: { statCostForRoi2: { value: empty ? 0 : 3 } } }
            } : optional ? {
                adGoodsMap: { [id]: [{ ...product, sellNum: page }] },
                adId2PairsMap: { [id]: { [product.id]: ['test-uid'] } },
                supplementalField: `补充列表返回字段 ${page}`,
                pagination
            } : {
                adInfos: empty ? [] : [{ id, advId: account, name: `计划 ${page}` }],
                adStatsMap: empty ? {} : { [id]: { metrics: pageMetrics } },
                adGoodsMap: empty ? {} : { [id]: [product] },
                listOnlyField: { page, value: `列表返回字段 ${page}` },
                sessionId: empty ? '' : sessionId(page),
                pagination
            };
            const finish = () => {
                const failed = route === 'required' && (page === failedPage || (trendDay && trendDay === failedTrendDay));
                this.status = failed ? 503 : 200;
                this.responseText = JSON.stringify({ status_code: 0, data });
                this.dispatchEvent(new Event('loadend'));
            };
            const delay = page === 1 && delayedResponses[route];
            if (delay) schedule(delay, finish);
            else finish();
        }
    }
    const nativeXhrMethods = ['open', 'send', 'setRequestHeader'].map((name) => [name, MockXhr.prototype[name]]);
    const qc = setup({
        getElementById(id) {
            if (/^ad-name-\d+$/.test(id)) {
                return visibleRows.includes(id.slice('ad-name-'.length)) ? element('计划') : null;
            }
            assert.fail(`The top-level capture must not inspect individual plans: ${id}`);
        },
        querySelectorAll(selector) {
            assert.doesNotMatch(selector, /\[role=["']?dialog|adinfo-block|下一页|next/);
            if (selector === 'label') return [selfSelection];
            if (selector.includes('输入抖音号名称/ID后回车搜索')) return selfSelected.checked && searchByDouyin ? [nativeSearch] : [];
            if (selector.includes('button.aurora-qc-input-clear-icon')) return selfSelected.checked ? [clearSearch] : [];
            if (selector.endsWith(' .aurora-qc-promotion-more-filter-search-icon')) return sdkCapture ? [magnifier] : [];
            if (selector === 'li.aurora-qc-pagination-total-text') {
                return visibleTotal === undefined ? [] : [element(`共 ${visibleTotal} 条记录`)];
            }
            if (selector.endsWith('.aurora-qc-select-content') && selfSelected.checked) {
                return [element('', { dispatchEvent() {}, click() { searchOptionsOpen = true; } })];
            }
            if (selector === '.aurora-qc-select-item-option' && selfSelected.checked && searchOptionsOpen) {
                return [element('抖音号', { click() { searchByDouyin = ++searchOptionClicks === 2; } })];
            }
            if (selector.includes('.shop-name')) return [element(shop)];
            if (selector.includes('aria-selected')) return [element('计划视图')];
            return [];
        }
    }, {
        ...nativeSearchEnvironment,
        window: {
            XMLHttpRequest: MockXhr,
            fetch(url) { assert.fail(`The top-level capture must reuse the page's XHR requests: ${url}`); }
        }
    }, planJob);
    if (sdkCapture) {
        for (const [name, original] of nativeXhrMethods) {
            const delegate = sdkCapture === 'replace' ? original : MockXhr.prototype[name];
            MockXhr.prototype[name] = function (...args) { return delegate.apply(this, args); };
        }
    }
    function sendNativeList(route, body) {
        const request = new qc.page.XMLHttpRequest();
        request.open('POST', `${origin}${qc.paths[route]}?aavid=${account}`, true);
        request.withCredentials = true;
        for (const [name, value] of headers) request.setRequestHeader(name, value);
        request.send(JSON.stringify(body));
    }
    function initialPlans() {
        assert.equal(selfSelected.checked, true);
        sendNativeList('summary', filter);
        if (!firstPageOnSearch) sendFirstPage();
    }
    function sendFirstPage() {
        sendNativeList('plans', requiredBody(1));
        if (!empty) sendNativeList('planOptional', optionalBody(1));
    }
    if (startManaged) {
        respond(qc, 'summary', filter, { totalNum: '0' });
        respond(qc, 'plans', { Params: { ...filter, PageParams: { Page: 1 } } }, { adInfos: [] });
    } else {
        initialPlans();
        if (modeReset) schedule(150, () => { selfSelected.checked = false; });
    }
    if (modeBlocked) {
        await assert.rejects(qc.collectProducts(planJob, shop, account, keyword), /商品自选/);
        assert.ok(selectionClicks > 0);
        assert.equal(searchOptionClicks, 0);
        assert.deepEqual(submittedKeywords, []);
        assert.deepEqual(requests, []);
        return;
    }
    const result = await qc.collectProducts(planJob, shop, account, keyword);
    assert.equal(selectionClicks, startManaged || modeReset ? 1 : 0);
    assert.equal(searchOptionClicks, resetSearch ? 2 : 0);
    assert.equal(magnifierClicks, sdkCapture ? 1 : 0);
    assert.deepEqual(submittedKeywords, resetSearch || firstPageOnSearch || sdkCapture ? [keyword] : []);
    assert.deepEqual(requests, empty ? [['summary', 1], ['required', 1]] : [
        ...(modeReset || sdkCapture === 'replace' ? [['summary', 1], ['required', 1], ['optional', 1]] : []),
        ['summary', 1], ['required', 1], ['optional', 1], ['required', 2], ['optional', 2],
        ...(trend ? trendDates.flatMap((day) => [
            ['daily', 1, day], ...(day === failedTrendDay ? [] : [['daily', 2, day]])
        ]) : [])
    ]);
    if (sdkCapture) assert.equal(qc.records.filter(({ path }) => path === qc.paths.plans).length, 1);
    return plain(result);
}

test('replays all Douyin search list pages without opening plans or clicking pagination', async () => {
    const result = await capturePlanSearch();
    assert.equal(result.plansChecked, 2);
    assert.equal(result.productCount, 1);
    assert.deepEqual(result.planRows.map(({ id }) => id), ['1', '2']);
    assert.equal(result.planRows[1].metrics.statCostForRoi2.valueStr, '2.00');
    assert.equal(result.planRows[1].goods[0].id, '3840801307485143351');
    assert.equal(result.summary.statCostForRoi2.value, 3);
    assert.deepEqual(result.listPages.map(({ page, required, optional }) => [
        page, required.listOnlyField.value, optional.supplementalField
    ]), [[1, '列表返回字段 1', '补充列表返回字段 1'], [2, '列表返回字段 2', '补充列表返回字段 2']]);
    assert.deepEqual(result.products, []);
    assert.equal(result.allProducts[0].spendCents, null);
    assert.doesNotMatch(JSON.stringify(result), /private-session-/);
});

test('archives an empty Douyin result without requesting further list pages', async () => {
    const result = await capturePlanSearch({ empty: true });
    assert.equal(result.plansChecked, 0);
    assert.deepEqual(result.planRows, []);
    assert.deepEqual(result.listPages.map(({ page }) => page), [1]);
});

test('stops a Douyin plan capture when a replay page fails', async () => {
    await assert.rejects(capturePlanSearch({ failedPage: 2 }), /503/);
});

test('collects plan trend days without changing the main list or replaying optional plan details', async () => {
    const result = await capturePlanSearch({ trend: true, failedTrendDay: '2026-12-04' });
    assert.equal(result.plansChecked, 2);
    assert.equal(result.planRows[0].metrics.statCostForRoi2.value, 1);
    assert.deepEqual(result.dailyMetrics, ['2026-12-03', '2026-12-05'].map((day) => ({
        date: day, items: [1, 2].map((page) => ({
            id: String(page), metrics: { statCostForRoi2: { value: 10 + page }, totalPayOrderGmvForRoi2: { value: 20 + page } }
        }))
    })));
});

test('waits for a slow initial Douyin summary and first page without resubmitting the search', async () => {
    const result = await capturePlanSearch({ delayedResponses: { summary: 5000, required: 6500 } });
    assert.equal(result.plansChecked, 2);
    assert.equal(result.summary.statCostForRoi2.value, 3);
});

test('keeps a matching summary that returns after resubmitting a search for a missing first page', async () => {
    const result = await capturePlanSearch({ firstPageOnSearch: true, delayedResponses: { summary: 5000 } });
    assert.equal(result.plansChecked, 2);
    assert.equal(result.summary.statCostForRoi2.value, 3);
});

test('distinguishes a stalled Douyin summary from a stalled first page', async () => {
    await assert.rejects(capturePlanSearch({ stalledResponse: 'summary' }), /等待抖音号计划汇总响应超时/);
    await assert.rejects(capturePlanSearch({ stalledResponse: 'required' }), /等待抖音号计划列表首页响应超时/);
});

test('accepts the visible plan total when a summary is unavailable and the first plan is visible', async () => {
    const result = await capturePlanSearch({ stalledResponse: 'summary', visibleTotal: 2, visibleRows: ['1'] });
    assert.equal(result.plansChecked, 2);
    assert.deepEqual(result.planRows.map(({ id }) => id), ['1', '2']);
    assert.deepEqual(result.summary, {});
});

test('rejects a visible total from a stale plan table when a summary is unavailable', async () => {
    await assert.rejects(capturePlanSearch({ stalledResponse: 'summary', visibleTotal: 2, visibleRows: ['99'] }),
        /等待抖音号计划汇总响应超时/);
});

test('recaptures the native Douyin search if the page SDK overwrites the installed XHR hooks', async () => {
    const result = await capturePlanSearch({ sdkCapture: 'replace' });
    assert.equal(result.plansChecked, 2);
});

test('does not duplicate capture when the page SDK wraps the installed XHR hooks', async () => {
    const result = await capturePlanSearch({ firstPageOnSearch: true, sdkCapture: 'wrap' });
    assert.equal(result.plansChecked, 2);
});

test('switches from full-store management and reads the refreshed self-selected plan responses', async () => {
    const result = await capturePlanSearch({ startManaged: true });
    assert.equal(result.plansChecked, 2);
    assert.deepEqual(result.planRows.map(({ id }) => id), ['1', '2']);
    assert.equal(result.summary.statCostForRoi2.value, 3);
});

test('reapplies the Douyin search when switching to self-selection resets the search', async () => {
    const result = await capturePlanSearch({ startManaged: true, resetSearch: true });
    assert.equal(result.plansChecked, 2);
    assert.deepEqual(result.planRows.map(({ id }) => id), ['1', '2']);
});

test('reselects self-selected products after a mode reset and ignores the previous plan summary', async () => {
    const result = await capturePlanSearch({ modeReset: true, delayedResponses: { summary: 500, required: 600 } });
    assert.equal(result.plansChecked, 2);
    assert.deepEqual(result.planRows.map(({ id }) => id), ['1', '2']);
});

test('does not submit a Douyin search when self-selected products never become active', async () => {
    await capturePlanSearch({ startManaged: true, modeBlocked: true });
});

const queueShops = [
    { name: shop, aavid: account, douyin: '10000001' },
    { name: 'chikoku女鞋旗舰店', aavid: '2345678901234567', douyin: '10000002' },
    { name: 'chikoku官方旗舰店', aavid: '3456789012345678', douyin: '10000003' }
];
const materialPath = '/dataV3/roi2-material-analysis';
const planPath = '/overall-prom';

function queueHarness({ type = 'batch', rejectUpload = () => false } = {}) {
    const actions = [];
    const uploads = [];
    const statuses = [];
    const archives = new Map();
    const session = new Map();
    const sessionStorage = {
        getItem: (key) => session.get(key),
        setItem: (key, value) => session.set(key, value),
        removeItem: (key) => session.delete(key)
    };
    const queueJob = {
        id: 'queue', type, date, startDate: date, endDate: date, top: 5, prepared: '', errors: [], shopIndex: 0,
        ...(type === 'batch' ? { phase: 'materials', materialDate: '2026-12-04' } : {}),
        shops: queueShops.map(({ name }) => name),
        accounts: Object.fromEntries(queueShops.map(({ name, douyin }) => [name, douyin]))
    };
    let current = queueShops[0];
    let location = new URL(`${origin}${planPath}?aavid=${current.aavid}`);
    let nextLocation;
    let runtime;

    function openDocument(initialJob) {
        if (nextLocation) {
            location = nextLocation;
            nextLocation = undefined;
        }
        function navigate(value) {
            assert.equal(nextLocation, undefined, 'only one full navigation per document');
            nextLocation = new URL(value);
            actions.push(['navigate', current.name, nextLocation.pathname]);
        }
        location.assign = navigate;
        location.replace = (url) => { location.href = url; };
        location.reload = () => navigate(location.href);

        return setup({
            querySelectorAll(selector) {
                if (selector === '.qc-navigator-account .shop-name:not(.gray)') return [element(current.name)];
                if (selector.includes('popover-hover-slot')) return [element('', { dispatchEvent() {} })];
                if (selector === '.checkout-account') return [element('切换', { click() {} })];
                if (selector.includes('.qc-ui-navigator-account-item')) {
                    return queueShops.map((candidate) => element(candidate.name, {
                        click() {
                            current = candidate;
                            location.searchParams.set('aavid', current.aavid);
                            actions.push(['switch', current.name]);
                        }
                    }));
                }
                return [];
            }
        }, {
            window: { location }, location, sessionStorage, MouseEvent: class {},
            GM_getValue: (key, fallback) => archives.get(key) ?? fallback,
            GM_setValue: (key, value) => archives.set(key, plain(value)),
            GM_xmlhttpRequest(options) {
                assert.equal(options.url, 'http://127.0.0.1:28888/api/qianchuan/snapshots');
                const snapshot = JSON.parse(options.data);
                uploads.push(snapshot);
                actions.push(['upload', snapshot.shop, snapshot.kind]);
                options.onload({ status: rejectUpload(snapshot) ? 503 : 200 });
            },
            queueStubs: {
                async collectMaterials(activeJob, name, aavid) {
                    actions.push(['collect', name, 'materials']);
                    assert.equal(location.pathname, materialPath);
                    assert.equal(name, current.name);
                    assert.equal(aavid, current.aavid);
                    assert.equal(activeJob.startDate, date);
                    assert.equal(activeJob.endDate, date);
                    return { startDate: activeJob.startDate, endDate: activeJob.endDate, rows: [], total: '0' };
                },
                async collectProducts(activeJob, name, aavid, douyin) {
                    actions.push(['collect', name, 'products']);
                    assert.equal(location.pathname, planPath);
                    assert.equal(name, current.name);
                    assert.equal(aavid, current.aavid);
                    assert.equal(douyin, current.douyin);
                    const params = new URLSearchParams(location.hash.slice(2));
                    assert.equal(params.get('searchValue'), douyin);
                    assert.equal(params.get('searchOption'), '4');
                    assert.equal(location.searchParams.get('dateRange'), `${activeJob.startDate},${activeJob.endDate}`);
                    return { productCount: 0, products: [], allProducts: [], planRows: [], plansChecked: 0 };
                },
                showStatus(message, error) { statuses.push({ message, error }); }
            }
        }, initialJob);
    }

    runtime = openDocument(queueJob);
    return {
        actions, uploads, statuses, archives,
        get state() { return runtime.readJob(); },
        get navigating() { return Boolean(nextLocation); },
        retry() { runtime.writeJob({ ...runtime.readJob(), paused: false }); },
        async runDocument() {
            if (nextLocation) runtime = openDocument(null);
            await runtime.run(runtime.readJob());
        }
    };
}

test('collects materials then Douyin plans and uploads both before switching to the next shop', async () => {
    const batch = queueHarness();
    for (const [storeIndex, store] of queueShops.entries()) {
        await batch.runDocument();
        assert.equal(batch.state.shopIndex, storeIndex);
        assert.equal(batch.state.phase, 'materials');
        assert.deepEqual(batch.actions.at(-1), ['navigate', store.name, materialPath]);

        await batch.runDocument();
        assert.equal(batch.state.shopIndex, storeIndex);
        assert.equal(batch.state.phase, 'products');
        assert.deepEqual(batch.actions.at(-1), ['navigate', store.name, planPath]);
    }
    await batch.runDocument();
    assert.deepEqual(batch.actions.filter(([action]) => action === 'collect' || action === 'upload' || action === 'switch'),
        queueShops.flatMap(({ name }, index) => [
            ...(index === 0 ? [] : [['switch', name]]),
            ['collect', name, 'materials'], ['collect', name, 'products'],
            ['upload', name, 'materials'], ['upload', name, 'products']
        ]));
    assert.deepEqual(batch.actions.filter(([action]) => action === 'switch'),
        queueShops.slice(1).map(({ name }) => ['switch', name]));
    assert.equal(batch.archives.size, 6);
    assert.deepEqual(batch.uploads.map((snapshot) => snapshot.date),
        queueShops.flatMap(() => [date, date]));
    for (const { data } of batch.uploads) {
        assert.equal(data.startDate, date);
        assert.equal(data.endDate, date);
    }
    assert.equal(batch.state, null);
    assert.equal(batch.navigating, false);
    assert.match(batch.statuses.at(-1).message, /完成/);
    assert.equal(Boolean(batch.statuses.at(-1).error), false);
});

test('recollects the first stage if a resumed material archive has a different range', async () => {
    const batch = queueHarness();
    await batch.runDocument();
    await batch.runDocument();
    assert.equal(batch.state.phase, 'products');

    const [[key, archive]] = batch.archives;
    batch.archives.set(key, { ...archive, startDate: '2026-12-04' });
    await batch.runDocument();

    assert.equal(batch.state.phase, 'materials');
    assert.deepEqual(batch.actions.at(-1), ['navigate', shop, materialPath]);
    assert.equal(batch.uploads.length, 0);
});

test('pauses on a failed plan upload and resumes with the locally collected result', async () => {
    let failOnce = true;
    const batch = queueHarness({
        rejectUpload(snapshot) {
            if (!failOnce || snapshot.kind !== 'products') return false;
            failOnce = false;
            return true;
        }
    });
    await batch.runDocument();
    await batch.runDocument();
    await batch.runDocument();
    assert.equal(batch.state.paused, true);
    assert.equal(batch.state.shopIndex, 0);
    assert.equal(batch.state.phase, 'products');
    assert.equal(batch.navigating, false);
    assert.match(batch.state.error, /503/);
    assert.equal(batch.archives.size, 2);
    assert.equal(batch.statuses.at(-1).error, true);

    batch.retry();
    await batch.runDocument();
    assert.deepEqual(batch.actions.filter(([action]) => action === 'collect' || action === 'upload'), [
        ['collect', shop, 'materials'], ['collect', shop, 'products'],
        ['upload', shop, 'materials'], ['upload', shop, 'products'], ['upload', shop, 'products']
    ]);
    assert.deepEqual(batch.uploads[1], batch.uploads[2]);
    assert.equal(batch.state.shopIndex, 1);
    assert.equal(batch.state.phase, 'materials');
    assert.equal(batch.navigating, true);
});

test('keeps standalone material and product collection jobs on their own stage', async () => {
    for (const type of ['materials', 'products']) {
        const single = queueHarness({ type });
        for (let index = 0; index <= queueShops.length; index++) await single.runDocument();
        assert.equal(single.state, null);
        assert.deepEqual(single.uploads.map(({ kind }) => kind), queueShops.map(() => type));
        assert.deepEqual(single.actions.filter(([action]) => action === 'collect'),
            queueShops.map(({ name }) => ['collect', name, type]));
    }
});
