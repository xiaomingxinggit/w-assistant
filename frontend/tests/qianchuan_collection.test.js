const assert = require('node:assert/strict');
const { resolveObjectURL } = require('node:buffer');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.resolve(__dirname, '../src/douyin_sentinel.user.js'), 'utf8');
const entry = '    let captureInstalled = false;';
assert.ok(source.includes(entry), 'Qianchuan startup entry for test instrumentation');
const instrumented = source.replace(entry, `
    const renderCollectionStatus = globalThis.observeCollectionStatus;
    if (globalThis.queueStubs) {
        collectMaterials = queueStubs.collectMaterials;
        collectProducts = queueStubs.collectProducts;
        showStatus = queueStubs.showStatus;
    }
    if (globalThis.observeStatus) showStatus = globalThis.observeStatus;
    if (globalThis.jobAtMount) writeJob(globalThis.jobAtMount);
    if (globalThis.performanceStubs) {
        collectShopPerformance = performanceStubs.collectShopPerformance;
        showStatus = performanceStubs.showStatus;
    }
    globalThis.qianchuan = {
        reportProgress: message => showStatus(message),
        archiveKey, buildPage, planFilter,
        paths, collectMaterials, collectProducts, archiveAssociation,
        livePerformanceTemplate, collectLivePerformance, livePerformanceCsv, openLivePerformanceDetail,
        livePerformanceSyncState, syncLivePerformanceArchive,
        query, record, records, readJob, writeJob, run, clearQianchuanCache, page: window
    };
    ${entry}`);

const origin = 'https://qianchuan.jinritemai.com';
const account = '1234567890123456';
const shop = 'chikoku鞋类旗舰店';
const date = '2026-12-05';
const keyword = '测试抖音号';
const job = { id: 'test', type: 'products', date };

function setup(dom = {}, globals = {}, initialJob = job, pathname = '/overall-prom', query = `aavid=${account}`) {
    const storage = new Map();
    const location = new URL(`${origin}${pathname}?${query}`);
    const { window: windowOverrides, ...otherGlobals } = globals;
    const context = {
        URL, URLSearchParams, Request, AbortSignal, crypto, location,
        window: { location, Request, AbortSignal, XMLHttpRequest: class {}, fetch: () => Promise.resolve(), ...windowOverrides },
        sessionStorage: {
            getItem: (key) => storage.get(key),
            setItem: (key, value) => storage.set(key, value),
            removeItem: (key) => storage.delete(key)
        },
        document: { readyState: 'loading', addEventListener() {}, ...dom },
        GM_getValue: (_key, fallback) => fallback,
        setTimeout,
        clearTimeout,
        ...otherGlobals
    };
    vm.runInNewContext(instrumented, context, { filename: 'douyin_sentinel.user.js' });
    if (initialJob) context.qianchuan.writeJob({ ...initialJob });
    return context.qianchuan;
}

const plain = (data) => JSON.parse(JSON.stringify(data));

function liveTemplateRetryFixture({ responseOn, responseAfter = 1000, stopAfter, showToday = true, otherPlanOn, planChangeAfter } = {}) {
    const planId = '779001';
    const otherPlan = '779002';
    const yesterdayDay = '2026-12-07';
    const todayDay = '2026-12-08';
    const validDay = '2026-12-05';
    const epoch = Date.parse('2026-12-08T00:00:00Z');
    const storage = new Map();
    const archives = new Map();
    const triggers = [];
    const shortcuts = [];
    const requests = [];
    const messages = [];
    const scheduled = [];
    let time = 0;
    let calendarOpen = false;
    function schedule(delay, callback) {
        scheduled.push({ at: time + delay, callback });
        scheduled.sort((a, b) => a.at - b.at);
    }
    const qianchuanJob = {
        id: 'live-template-test', type: 'performance', shops: [shop], shopIndex: 0,
        prepared: `${shop}:${account}`, date: validDay, startDate: validDay, endDate: validDay
    };
    class LiveXhr extends EventTarget {
        open() {}
        setRequestHeader() {}
        send(body) {
            const day = JSON.parse(body).StartTime.slice(0, 10);
            requests.push(day);
            const complete = () => {
                this.status = 200;
                this.responseType = 'json';
                this.response = { status_code: 0, data: { StatsData: { TotalCount: 1, Rows: [{
                    Dimensions: { stat_time_hour: { ValueStr: `${day} 09:00:00` } },
                    Metrics: {
                        stat_cost_for_overall_roi2: { ValueStr: '3.00' },
                        total_pay_order_gmv_include_coupon_for_roi2: { ValueStr: '20.00' },
                        total_refund_order_gmv_for_roi2_1h_rate: { ValueStr: '0.00%' }
                    }
                }] } } };
                this.dispatchEvent(new Event('loadend'));
            };
            if (day !== validDay) schedule(responseAfter, complete);
            else complete();
        }
    }
    const visibleNode = (label, attributes = {}) => element(label, {
        isConnected: true, getAttribute: (key) => attributes[key] ?? null
    });
    const name = visibleNode(shop);
    const id = visibleNode(`ID: ${account}`, { title: `ID: ${account}` });
    const header = {
        ...visibleNode(''),
        querySelectorAll: (selector) => selector === '.shop-name.gray' ? [id] : [name]
    };
    const calendar = { ...visibleNode(''), click: () => { calendarOpen = true; } };
    const dates = [['昨天', yesterdayDay], ...(showToday ? [['今天', todayDay]] : [])];
    const buttons = dates.map(([label, nativeDay]) => ({
        ...visibleNode(label), matches: () => true,
        click() {
            calendarOpen = false;
            triggers.push(time);
            shortcuts.push(label);
            if (triggers.length !== responseOn && triggers.length !== otherPlanOn) return;
            const request = new LiveXhr();
            const requestedPlan = triggers.length === otherPlanOn ? otherPlan : planId;
            request.open('POST', `${origin}/ad/api/data/v1/common/statQuery?reqFrom=compareTrend&aavid=${account}&adId=${requestedPlan}`);
            request.send(JSON.stringify({ StartTime: `${nativeDay} 00:00:00`, EndTime: `${nativeDay} 23:59:59` }));
        }
    }));
    const dropdown = { ...visibleNode(''), querySelectorAll: () => buttons };
    const qc = setup({
        querySelectorAll(selector) {
            if (selector === '.qc-navigator-account .shop-name:not(.gray)') return [name];
            if (selector === '.qc-navigator-account .account-info-box') return [header];
            if (selector.includes('detailHeader-')) return [visibleNode(shop)];
            if (selector.includes('picker-dropdown')) return calendarOpen ? [dropdown] : [];
            if (selector.includes('date-range="start"')) return [calendar];
            return [];
        }
    }, {
        AbortController,
        Date: class extends Date {
            constructor(...args) { super(...(args.length ? args : [epoch + time])); }
            static now() { return epoch + time; }
        },
        setTimeout(callback, delay) {
            if (callback.name === 'mountPanel') return;
            queueMicrotask(() => {
                const end = time + delay;
                while (scheduled[0]?.at <= end) {
                    const next = scheduled.shift();
                    time = next.at;
                    next.callback();
                }
                time = end;
                callback();
            });
        },
        sessionStorage: {
            getItem: (key) => storage.get(key) ?? null,
            setItem: (key, value) => storage.set(key, value),
            removeItem: (key) => storage.delete(key)
        },
        GM_getValue: (key, fallback) => archives.get(key) ?? fallback,
        GM_setValue: (key, value) => archives.set(key, plain(value)),
        GM_xmlhttpRequest(options) { acceptLiveUpload(options); },
        observeStatus: (message) => messages.push(message),
        window: {
            XMLHttpRequest: LiveXhr,
            getComputedStyle: () => ({ opacity: '1', display: 'block', visibility: 'visible' })
        }
    }, qianchuanJob, '/overall-prom/detail', `aavid=${account}&adId=${planId}`);
    if (stopAfter !== undefined) schedule(stopAfter, () => storage.clear());
    if (planChangeAfter !== undefined) schedule(planChangeAfter, () => qc.page.location.searchParams.set('adId', otherPlan));
    return {
        qc, triggers, shortcuts, requests, messages, yesterdayDay, todayDay, validDay,
        get reportCount() { return [...archives.keys()].filter(key => JSON.parse(key)[1] === 'performance').length; },
        run: () => qc.run(qc.readJob()), elapsed: () => time
    };
}

test('live statistics use an initial response within three seconds without retrying', async () => {
    const fixture = liveTemplateRetryFixture({ responseOn: 1, responseAfter: 2900 });
    await fixture.run();
    assert.deepEqual(fixture.triggers, [0]);
    assert.deepEqual(fixture.shortcuts, ['昨天']);
    assert.deepEqual(fixture.requests, [fixture.yesterdayDay, fixture.validDay]);
    assert.equal(fixture.qc.readJob(), null);
    assert.equal(fixture.reportCount, 1);
});

test('live statistics pause only after the first click and all three capture retries time out', async () => {
    const fixture = liveTemplateRetryFixture();
    await fixture.run();
    assert.deepEqual(fixture.triggers, [0, 3000, 6000, 9000]);
    assert.deepEqual(fixture.shortcuts, ['昨天', '今天', '昨天', '今天']);
    assert.equal(fixture.elapsed(), 12000);
    assert.equal(fixture.qc.readJob()?.paused, true);
    assert.match(fixture.qc.readJob().error, /直播小时统计请求.*超时/);
    assert.deepEqual(fixture.requests, []);
    assert.equal(fixture.reportCount, 0);
});

test('live statistics stop triggering once a retry receives the requested template', async () => {
    const fixture = liveTemplateRetryFixture({ responseOn: 2 });
    await fixture.run();
    assert.deepEqual(fixture.triggers, [0, 3000]);
    assert.deepEqual(fixture.shortcuts, ['昨天', '今天']);
    assert.deepEqual(fixture.requests, [fixture.todayDay, fixture.validDay]);
    assert.equal(fixture.qc.readJob(), null);
    assert.equal(fixture.reportCount, 1);
});

test('an observed live statistics request gets time to finish without repeating the calendar click', async () => {
    const fixture = liveTemplateRetryFixture({ responseOn: 1, responseAfter: 5000 });
    await fixture.run();
    assert.deepEqual(fixture.triggers, [0]);
    assert.equal(fixture.elapsed(), 5000);
    assert.deepEqual(fixture.requests, [fixture.yesterdayDay, fixture.validDay]);
    assert.equal(fixture.qc.readJob(), null);
    assert.equal(fixture.reportCount, 1);
});

test('live statistics fall back to yesterday when today is unavailable on retry', async () => {
    const fixture = liveTemplateRetryFixture({ responseOn: 2, showToday: false });
    await fixture.run();
    assert.deepEqual(fixture.triggers, [0, 3000]);
    assert.deepEqual(fixture.shortcuts, ['昨天', '昨天']);
    assert.equal(fixture.reportCount, 1);
});

test('stopping while waiting for live statistics prevents another calendar click', async () => {
    for (const responseOn of [undefined, 1]) {
        const fixture = liveTemplateRetryFixture({ responseOn, responseAfter: 5000, stopAfter: 1500 });
        await fixture.run();
        assert.deepEqual(fixture.triggers, [0]);
        assert.deepEqual(fixture.requests, responseOn ? [fixture.yesterdayDay] : []);
        assert.equal(fixture.qc.readJob(), null);
        assert.equal(fixture.reportCount, 0);
        assert.doesNotMatch(fixture.messages.join('\n'), /已暂停/);
    }
});

test('an unrelated plan request does not defer the next live statistics retry', async () => {
    const fixture = liveTemplateRetryFixture({ responseOn: 2, responseAfter: 5000, otherPlanOn: 1 });
    await fixture.run();
    assert.deepEqual(fixture.triggers, [0, 3000]);
    assert.deepEqual(fixture.requests, [fixture.yesterdayDay, fixture.todayDay, fixture.validDay]);
    assert.equal(fixture.qc.readJob(), null);
    assert.equal(fixture.reportCount, 1);
});

test('changing the current plan while waiting for live statistics stops the attempts immediately', async () => {
    const fixture = liveTemplateRetryFixture({ responseOn: 1, responseAfter: 5000, planChangeAfter: 1500 });
    await fixture.run();
    assert.deepEqual(fixture.triggers, [0]);
    assert.equal(fixture.elapsed(), 1500);
    assert.deepEqual(fixture.requests, [fixture.yesterdayDay]);
    assert.equal(fixture.qc.readJob()?.paused, true);
    assert.match(fixture.qc.readJob().error, /直播计划已切换/);
    assert.equal(fixture.reportCount, 0);
});

test('live statistics use a verified native detail request and replay only the selected days', async () => {
    const planId = '779001';
    const scope = { account, planId };
    const requests = [];
    const originalDay = '2026-06-04';
    const firstDay = '2026-06-05';
    const lastDay = '2026-06-06';
    const body = day => ({ StartTime: `${day} 00:00:00`, EndTime: `${day} 23:59:59`, reqFrom: 'compareTrend' });
    const response = day => ({ status_code: 0, data: { StatsData: { TotalCount: 1, Rows: [{
        Dimensions: { stat_time_hour: { ValueStr: `${day} 09:00:00` } },
        Metrics: {
            stat_cost_for_overall_roi2: { ValueStr: '1,002.50' }, stat_cost_for_roi2: { ValueStr: '9.00' },
            total_pay_order_gmv_include_coupon_for_roi2: { ValueStr: '2000.00' },
            total_refund_order_gmv_for_roi2_1h_rate: { ValueStr: '5.00%' }
        }
    }] } } });
    const qc = setup({}, { window: {
        async fetch(input, options) {
            const payload = JSON.parse(options?.body ?? await input.clone().text());
            requests.push(payload);
            return new Response(JSON.stringify(response(payload.StartTime.slice(0, 10))));
        }
    } }, null, '/uni-prom/detail', `aavid=${account}&adId=${planId}`);
    const endpoint = `${origin}${qc.paths.material}`;
    const capture = (requestFrom, advertiser) => qc.page.fetch(new Request(
        `${endpoint}?reqFrom=${requestFrom}&aavid=${advertiser}&adId=${planId}`,
        { method: 'POST', body: JSON.stringify(body(originalDay)) }
    ));

    await capture('roi2_material_list', account);
    await capture('compareTrend', '99999');
    assert.equal(qc.livePerformanceTemplate(scope), undefined);
    await capture('compareTrend', account);
    for (let i = 0; i < 30 && !qc.livePerformanceTemplate(scope); i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(qc.livePerformanceTemplate(scope));
    assert.equal(requests.length, 3);

    const progress = [];
    const rows = plain(await qc.collectLivePerformance(scope, firstDay, lastDay, { onProgress: value => progress.push(plain(value)) }));
    assert.deepEqual(requests.slice(3), [body(firstDay), body(lastDay)]);
    assert.deepEqual(rows, [firstDay, lastDay].map(day => ({
        date: day, time: '09:00:00', cost: 1002.5, gmv: 2000, refundRate1h: 0.05
    })));
    assert.deepEqual(progress, [{ completed: 1, total: 2 }, { completed: 2, total: 2 }]);
    assert.equal(qc.livePerformanceCsv(rows), '\uFEFF日期,时段,消耗,GMV,1小时内退款率\r\n' +
        `${firstDay},09:00:00,1002.5,2000,5%\r\n${lastDay},09:00:00,1002.5,2000,5%`);
    qc.page.location.searchParams.set('adId', '779002');
    await assert.rejects(qc.collectLivePerformance(scope, firstDay, lastDay), /当前直播计划/);
    assert.equal(requests.length, 5);
});

function acceptLiveUpload(options, outcome = 'accepted', collectedAt = JSON.parse(options.data).collectedAt) {
    options.onload({ status: 200, responseText: JSON.stringify({ status: 'ok', outcome, collectedAt }) });
}

const sampleLiveReport = {
    startDate: '2026-12-01', endDate: date, collectedAt: '2026-12-06T01:00:00.000Z',
    rows: [{ date, time: '09:00:00', cost: 10, gmv: 200, refundRate1h: 0.05 }]
};

test('an upload failure keeps local live rows and continues collection on the next store', async () => {
    const stores = [shop, 'chikoku官方旗舰店', 'chikoku女鞋旗舰店'];
    const visited = [];
    const archives = new Map();
    const uploads = [];
    let secondStoreUnavailable = true;
    const qc = setup({}, {
        GM_getValue: (key, fallback) => archives.get(key) ?? fallback,
        GM_setValue: (key, value) => archives.set(key, value),
        GM_xmlhttpRequest(options) {
            const payload = JSON.parse(options.data);
            const key = qc.archiveKey('performance', payload.shop, date);
            assert.ok(archives.has(key), 'report must be archived before uploading');
            assert.equal(options.url, 'http://127.0.0.1:28888/api/qianchuan/live-performance');
            assert.equal(options.method, 'POST');
            assert.equal(options.anonymous, true);
            assert.equal(options.timeout, 8000);
            uploads.push(payload);
            if (payload.shop === stores[0]) options.onload({ status: 503 });
            else acceptLiveUpload(options);
        },
        performanceStubs: {
            async collectShopPerformance(_job, store) {
                visited.push(store);
                if (store === stores[1] && secondStoreUnavailable) throw new Error('直播计划正在加载');
                return sampleLiveReport;
            },
            showStatus() {}
        }
    }, { id: 'live-job', type: 'performance', date, shops: stores, shopIndex: 0 });

    await qc.run(qc.readJob());
    const paused = qc.readJob();
    assert.equal(paused.paused, true);
    assert.equal(paused.shopIndex, 1);
    assert.deepEqual(visited, stores.slice(0, 2));
    const firstKey = qc.archiveKey('performance', stores[0], date);
    const firstReport = archives.get(firstKey);
    assert.deepEqual(firstReport.rows, sampleLiveReport.rows);
    assert.match(qc.livePerformanceSyncState(firstKey, firstReport).syncError, /503/);
    assert.equal(qc.livePerformanceSyncState(firstKey, firstReport).syncedAt, undefined);

    secondStoreUnavailable = false;
    qc.writeJob({ ...paused, paused: false });
    await qc.run(qc.readJob());
    assert.deepEqual(visited, [stores[0], stores[1], stores[1], stores[2]]);
    assert.equal(qc.readJob(), null);
    assert.equal(stores.every(store => archives.has(qc.archiveKey('performance', store, date))), true);
    const { startDate, endDate, collectedAt, rows } = sampleLiveReport;
    assert.deepEqual(uploads, stores.map(store => ({ shop: store, date, collectedAt, data: { startDate, endDate, rows } })));
    for (const store of stores.slice(1)) {
        const key = qc.archiveKey('performance', store, date);
        assert.ok(qc.livePerformanceSyncState(key, archives.get(key)).syncedAt);
    }
});

function liveUploadFixture() {
    const values = new Map();
    const requests = [];
    const globals = {
        GM_getValue: (key, fallback) => values.get(key) ?? fallback,
        GM_setValue: (key, value) => values.set(key, plain(value)),
        GM_listValues: () => [...values.keys()],
        GM_deleteValue: (key) => values.delete(key),
        GM_xmlhttpRequest: (options) => requests.push(options)
    };
    const qc = setup({}, globals, null);
    const key = qc.archiveKey('performance', shop, date);
    const report = { ...sampleLiveReport, archiveRevision: 'first-report' };
    values.set(key, report);
    return { qc, key, report, values, requests, openTab: () => setup({}, globals, null) };
}

test('a live upload requires an explicit acknowledgement and can resend an already synced report', async () => {
    const { qc, key, report, values, requests } = liveUploadFixture();
    const synchronize = () => qc.syncLivePerformanceArchive(key, shop, date, report);
    const rejected = synchronize();
    requests.shift().onload({ status: 200, responseText: '<html>index</html>' });
    await assert.rejects(rejected, /未确认/);
    assert.match(qc.livePerformanceSyncState(key, report).syncError, /未确认/);

    const firstUpload = synchronize();
    const sameUpload = synchronize();
    assert.equal(requests.length, 1);
    acceptLiveUpload(requests.shift(), 'up-to-date');
    assert.deepEqual(await Promise.all([firstUpload, sameUpload]), ['synced', 'synced']);
    assert.ok(qc.livePerformanceSyncState(key, report).syncedAt);

    values.set('backend_url', 'http://localhost:39999');
    assert.equal(qc.livePerformanceSyncState(key, report).syncedAt, undefined);
    const sentAgain = synchronize();
    assert.equal(requests[0].url, 'http://localhost:39999/api/qianchuan/live-performance');
    acceptLiveUpload(requests.shift(), 'stale', '2026-12-06T02:00:00.000Z');
    assert.equal(await sentAgain, 'superseded');
    assert.equal(qc.livePerformanceSyncState(key, report).syncedAt, undefined);
    assert.match(qc.livePerformanceSyncState(key, report).syncError, /较新/);
    assert.deepEqual(values.get(key).rows, sampleLiveReport.rows);
});

test('late live upload callbacks leave newer reports and cleared caches intact', async () => {
    const { qc, key, report, values, requests, openTab } = liveUploadFixture();
    const originalUpload = qc.syncLivePerformanceArchive(key, shop, date, report);
    const replacement = { ...report, archiveRevision: 'second-report', collectedAt: '2026-12-06T02:00:00.000Z', rows: [] };
    values.set(key, replacement);
    const newUpload = qc.syncLivePerformanceArchive(key, shop, date, replacement);
    acceptLiveUpload(requests.pop());
    assert.equal(await newUpload, 'synced');
    acceptLiveUpload(requests.shift());
    assert.equal(await originalUpload, 'superseded');
    assert.equal(qc.livePerformanceSyncState(key, report).syncedAt, undefined);
    assert.ok(qc.livePerformanceSyncState(key, replacement).syncedAt);
    assert.deepEqual(values.get(key), replacement);

    const lateUpload = qc.syncLivePerformanceArchive(key, shop, date, replacement);
    assert.equal(openTab().clearQianchuanCache(), 1);
    requests.shift().ontimeout();
    assert.equal(await lateUpload, 'superseded');
    assert.equal(values.has(key), false);
    assert.equal([...values.keys()].some(candidate => candidate.includes('performance-sync')), false);
});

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

function mountQianchuanPanel(positions = new Map(), jobAtMount = null, browser = {}) {
    let collectionStatus = null;
    const nodes = new Map();
    const timers = [];
    const intervals = new Map();
    const panelNode = () => ({
        style: {}, dataset: {}, validity: { valid: true }, reportValidity: () => true,
        children: [],
        append(...elements) {
            for (const element of elements) {
                if (element.parentElement) {
                    element.parentElement.children = element.parentElement.children.filter(child => child !== element);
                }
                element.parentElement = this;
                this.children.push(element);
            }
        },
        replaceChildren(...elements) {
            for (const child of this.children) child.parentElement = null;
            this.children = [];
            this.append(...elements);
        },
        setAttribute(name, value) { this[name] = value; },
        toggleAttribute() {},
        focus() { this.focused = true; }
    });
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
    const panel = { ...positioned(760, 20, 420, 400), hidden: true, toggleAttribute() {} };
    const toggle = { ...pointerTarget(), setAttribute() {}, focus() {}, closest: () => toggle };
    const header = pointerTarget();
    const shortcut = {
        attributes: new Map(),
        setAttribute(name, value) { this.attributes.set(name, value); }
    };
    const selectors = {
        '.wrap': panel,
        '.toggle': toggle,
        '.results': panelNode(),
        '.shortcut-btn': shortcut,
        '.status': panelNode(),
        fieldset: panelNode(),
        header
    };
    const root = {
        querySelector: (selector) => selectors[selector] ?? null,
        querySelectorAll: () => [],
        getElementById(id) {
            if (!nodes.has(id)) {
                const node = panelNode();
                if (id === 'productTab') node.textContent = '商品统计';
                if (id === 'liveTab') node.textContent = '直播业绩';
                nodes.set(id, node);
            }
            return nodes.get(id);
        }
    };
    const host = { ...positioned(1060, 68, 120, 38), attachShadow: () => root };
    const qc = setup({
        readyState: 'complete',
        body: { append() {} },
        getElementById: () => null,
        querySelectorAll: () => [],
        createElement(tag) {
            if (tag === 'div' && !host.id) return host;
            const node = panelNode();
            if (tag === 'a') node.click = () => browser.onDownload?.(node);
            return node;
        }
    }, {
        jobAtMount,
        observeCollectionStatus(status) { collectionStatus = status; },
        Blob,
        crypto: browser.crypto || { randomUUID: () => 'panel-job' },
        Date: class extends Date {
            constructor(...args) { super(...(args.length ? args : ['2026-12-04T16:30:00Z'])); }
        },
        window: { innerWidth: 1200, innerHeight: 900, addEventListener() {} },
        GM_getValue: (key, fallback) => positions.get(key) ?? fallback,
        GM_setValue: (key, value) => positions.set(key, plain(value)),
        GM_listValues: () => [...positions.keys()],
        GM_xmlhttpRequest: browser.request,
        setInterval: (callback, delay) => intervals.set(delay, callback),
        setTimeout(callback, delay) {
            if (delay === 0 || delay === 100) timers.push(callback);
        }
    }, null);
    return {
        nodes, host, panel, toggle, header, positions, timers, shortcut, markup: root.innerHTML, qc,
        get collectionStatus() { return collectionStatus; },
        pollCommands: () => intervals.get(2000)?.(),
        results: selectors['.results'], status: selectors['.status']
    };
}

function mountedText(element) {
    return [element.textContent, ...element.children.map(mountedText)].filter(Boolean).join(' ');
}

test('dashboard dispatch uses the local Qianchuan tab with its own dates and retries receipts without relaunching work', async () => {
    const requests = [];
    const { nodes, qc, positions, pollCommands } = mountQianchuanPanel(new Map(), null, {
        crypto, request: options => requests.push(options)
    });
    const payload = () => JSON.parse(requests.at(-1).data);
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const reply = async (command, receiptAccepted) => {
        requests.at(-1).onload({ status: 200, responseText: JSON.stringify({ command, receiptAccepted }) });
        await settle();
    };
    positions.set('backend_url', 'https://example.com');
    await pollCommands();
    assert.equal(requests.length, 0);
    positions.set('backend_url', 'http://localhost:28889/ignored');
    void pollCommands();
    await pollCommands();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'http://localhost:28889/api/sentinel/commands/poll');
    assert.deepEqual(plain(requests[0].headers), { 'Content-Type': 'application/json', 'X-W-Assistant-Client': '1' });
    assert.equal(requests[0].anonymous, true);
    assert.equal(requests[0].redirect, 'error');
    assert.equal(payload().kind, 'qianchuan');
    assert.ok(payload().label.includes(account));
    const { clientId, clientKey } = payload();
    assert.match(clientId, /^[\da-f-]{36}$/);
    assert.match(clientKey, /^[\da-f-]{36}$/);
    assert.notEqual(clientId, clientKey);
    assert.deepEqual(payload().actions, ['qianchuan.products.start', 'qianchuan.live.start', 'qianchuan.job.resume', 'qianchuan.job.stop']);

    await reply({ id: 'disabled', action: 'qianchuan.live.start' });
    assert.match(payload().receipt.message, /自动化总控/);
    assert.equal(payload().receipt.status, 'failed');
    assert.equal(qc.readJob(), null);
    await reply({ id: 'unknown', action: 'constructor' }, true);
    assert.equal(payload().receipt.status, 'failed');
    assert.match(payload().receipt.message, /不支持/);

    nodes.get('liveEnabled').checked = true;
    nodes.get('liveStartDate').value = '2026-12-02';
    nodes.get('liveEndDate').value = '2026-12-03';
    const live = { id: 'live', action: 'qianchuan.live.start' };
    await reply(live, false);
    const liveReceipt = payload().receipt;
    assert.equal(liveReceipt.status, 'succeeded');
    assert.equal(qc.readJob().type, 'performance');
    assert.equal(qc.readJob().startDate, '2026-12-02');
    assert.equal(qc.readJob().endDate, '2026-12-03');
    nodes.get('stop').onclick();
    requests.at(-1).onerror();
    await settle();
    void pollCommands();
    assert.deepEqual(payload().receipt, liveReceipt);
    await reply(live, true);
    void pollCommands();
    assert.deepEqual(payload().receipt, liveReceipt);
    assert.equal(qc.readJob(), null);

    nodes.get('startDate').value = '2026-12-01';
    await reply({ id: 'batch', action: 'qianchuan.products.start' }, true);
    const batch = qc.readJob();
    assert.equal(batch.type, 'batch');
    assert.equal(batch.startDate, '2026-12-01');
    assert.equal(payload().receipt.status, 'succeeded');
    qc.writeJob({ ...batch, paused: true });
    await reply({ id: 'busy', action: 'qianchuan.products.start' }, true);
    assert.equal(payload().receipt.status, 'failed');
    assert.match(payload().receipt.message, /已有千川采集任务/);
    await reply({ id: 'resume', action: 'qianchuan.job.resume' }, true);
    assert.equal(payload().receipt.status, 'succeeded');
    assert.equal(qc.readJob().paused, false);
    assert.equal(qc.readJob().id, batch.id);
    await reply({ id: 'stop', action: 'qianchuan.job.stop' }, true);
    assert.equal(payload().receipt.status, 'succeeded');
    assert.equal(qc.readJob(), null);
    assert.equal(payload().clientKey, clientKey);
    await reply(null, true);
    positions.set('backend_url', 'http://127.0.0.1:28888');
    void pollCommands();
    assert.notEqual(payload().clientKey, clientKey);
    assert.notEqual(payload().clientId, clientId);
    assert.equal(payload().receipt, undefined);
    await reply(null);
});

function confirmLiveUpload(request, outcome = 'accepted') {
    const { collectedAt } = JSON.parse(request.data);
    request.onload({
        status: 200,
        responseText: JSON.stringify({ status: 'ok', outcome, collectedAt, saved: outcome === 'accepted' })
    });
}

test('the Qianchuan tabs switch actions and keep product and live archives separate', () => {
    const key = kind => JSON.stringify(['xiaozhushou:qianchuan:v1', kind, shop, date, '']);
    const { nodes, results, positions } = mountQianchuanPanel(new Map([
        [key('materials'), { rows: [{ id: 'm' }] }],
        [key('performance'), { startDate: date, endDate: date, rows: [{ date, time: '09:00:00', cost: 10, gmv: 200 }] }]
    ]));
    const productTab = nodes.get('productTab');
    const liveTab = nodes.get('liveTab');
    assert.equal(productTab['aria-selected'], 'true');
    assert.equal(nodes.get('productPanel').hidden, false);
    assert.equal(nodes.get('livePanel').hidden, true);
    assert.match(mountedText(results), /已采集素材 1 条/);
    assert.doesNotMatch(mountedText(results), /直播小时明细/);

    liveTab.onclick();
    assert.equal(liveTab['aria-selected'], 'true');
    assert.equal(productTab.tabIndex, -1);
    assert.equal(nodes.get('livePanel').hidden, false);
    assert.equal(nodes.get('productPanel').hidden, true);
    assert.equal(nodes.get('collectionFeedback').parentElement, nodes.get('liveFeedback'));
    assert.equal(nodes.get('performance').disabled, true);
    assert.match(mountedText(nodes.get('liveResults')), /1 条小时明细/);
    assert.match(mountedText(nodes.get('liveResults')), /下载明细/);
    assert.doesNotMatch(mountedText(nodes.get('liveResults')), /已采集素材/);
    assert.equal(positions.get('xiaozhushou:qianchuan:v1:selected-view'), 'performance');

    liveTab.onkeydown({ key: 'ArrowLeft', preventDefault() {} });
    assert.equal(productTab['aria-selected'], 'true');
    assert.equal(productTab.focused, true);
    assert.equal(nodes.get('productPanel').hidden, false);
    assert.equal(nodes.get('livePanel').hidden, true);
    assert.equal(nodes.get('archiveDate').value, date);
});

test('Qianchuan store and stage progress stay visible after closing the panel or selecting the other tab', () => {
    const mounted = mountQianchuanPanel();
    const { nodes, qc } = mounted;
    assert.equal(mounted.collectionStatus, null);
    nodes.get('batch').onclick();
    assert.match(mounted.collectionStatus?.title || '', /千川商品 1\/3 店/);
    assert.match(mounted.collectionStatus.message, /乘方商品计划/);
    assert.doesNotMatch(mounted.collectionStatus.message, /1\/3/, 'store count is not a stage progress fraction');

    nodes.get('liveTab').onclick();
    nodes.get('close').onclick();
    qc.reportProgress(`${shop} 采集计划 26/40`);
    assert.equal(mounted.collectionStatus.state, 'running');
    assert.match(mounted.collectionStatus.message, /采集计划 26\/40/);
    nodes.get('stop').onclick();
    assert.equal(mounted.collectionStatus, null);
});

test('Qianchuan restores the paused live job, resumes its current store and clears the status on completion', async () => {
    const mounted = mountQianchuanPanel(new Map(), {
        ...job, type: 'performance', startDate: '2026-12-01', endDate: '2026-12-02', paused: true,
        shops: ['chikoku官方旗舰店', shop], shopIndex: 1, error: '等待计划详情'
    });
    const { nodes, qc } = mounted;
    assert.equal(mounted.collectionStatus?.state, 'paused');
    assert.match(mounted.collectionStatus.title, /直播业绩 2\/2 店/);
    assert.match(mounted.collectionStatus.message, /等待计划详情/);

    nodes.get('resume').onclick();
    assert.equal(mounted.collectionStatus.state, 'running');
    qc.reportProgress(`${shop} 直播业绩 1/2 天`);
    nodes.get('productTab').onclick();
    assert.match(mounted.collectionStatus.message, /直播业绩 1\/2 天/);
    await qc.run({ ...qc.readJob(), shopIndex: 2 });
    assert.equal(mounted.collectionStatus, null);
});

test('a paused live job opens the live tab and its controls remain reachable across tabs', () => {
    const preferences = new Map([['xiaozhushou:qianchuan:v1:selected-view', 'products']]);
    const { nodes, status } = mountQianchuanPanel(preferences, {
        ...job, type: 'performance', date, startDate: '2026-12-01', endDate: '2026-12-02',
        paused: true, shopIndex: 0, shops: [shop], error: '等待计划详情'
    });
    assert.equal(nodes.get('liveTab')['aria-selected'], 'true');
    assert.equal(nodes.get('liveStartDate').value, '2026-12-01');
    assert.equal(nodes.get('liveEndDate').value, '2026-12-02');
    assert.equal(nodes.get('liveEnabled').checked, true);
    assert.equal(nodes.get('liveRangeOptions').open, true);
    assert.equal(nodes.get('resume').hidden, false);
    assert.equal(nodes.get('progressCard').hidden, false);
    assert.match(status.textContent, /等待计划详情/);
    assert.match(mountedText(nodes.get('liveLog')), /等待计划详情/);

    nodes.get('productTab').onclick();
    assert.equal(nodes.get('stop').hidden, false);
    assert.equal(nodes.get('resume').hidden, false);
    assert.equal(nodes.get('progressCard').hidden, true);
    assert.equal(status.textContent, '直播业绩任务已暂停');

    nodes.get('stop').onclick();
    assert.equal(nodes.get('stop').hidden, true);
    nodes.get('liveTab').onclick();
    assert.equal(status.textContent, '已停止采集');
});

test('live controls plan a ChromeExTest monthly range and pick matching legacy archives without changing product dates', () => {
    const prefix = 'xiaozhushou:qianchuan:v1';
    const reportKey = (storedDay, period = '') => JSON.stringify([prefix, 'performance', shop, storedDay, period]);
    const { nodes } = mountQianchuanPanel(new Map([
        [reportKey('2026-12-05'), { startDate: '2026-11-01', endDate: '2026-12-01', rows: [{}], collectedAt: '2026-12-04T00:00:00Z' }],
        [reportKey('2026-11-01', '2026-11-02'), { startDate: '2026-11-01', endDate: '2026-11-02', rows: [{}, {}], collectedAt: '2026-12-05T00:00:00Z' }]
    ]));
    const month = nodes.get('liveMonth');
    const liveStart = nodes.get('liveStartDate');
    const liveEnd = nodes.get('liveEndDate');
    nodes.get('liveTab').onclick();
    assert.equal(month.value, '2026-12');
    assert.equal(liveStart.value, '2026-12-01');
    assert.equal(liveEnd.value, date);
    assert.equal(nodes.get('liveArchiveCount').textContent, '0 / 3');

    month.value = '2026-11';
    month.onchange();
    assert.equal(liveStart.value, '2026-11-01');
    assert.equal(liveEnd.value, '2026-12-01');
    assert.equal(nodes.get('liveArchiveCount').textContent, '1 / 3');
    assert.match(mountedText(nodes.get('liveResults')), /1 条小时明细 2026-11-01 至 2026-12-01/);

    liveEnd.value = '2026-11-02';
    liveEnd.onchange();
    assert.match(mountedText(nodes.get('liveResults')), /2 条小时明细 2026-11-01 至 2026-11-02/);
    const toggle = nodes.get('liveEnabled');
    toggle.checked = true;
    toggle.onchange();
    assert.equal(nodes.get('performance').disabled, false);
    assert.equal(nodes.get('startDate').value, '2026-12-03');
    assert.equal(nodes.get('endDate').value, date);

    month.value = '2027-01';
    month.onchange();
    assert.equal(liveStart.value, '');
    assert.equal(liveEnd.value, '');
    assert.equal(nodes.get('liveArchiveCount').textContent, '0 / 3');
});

test('live sync sends the vault selection including a same-month fallback with its original archive date', async () => {
    const otherShop = 'chikoku官方旗舰店';
    const startDate = '2026-12-01';
    const endDate = '2026-12-03';
    const archiveKey = (store, archiveDate, period) => JSON.stringify([
        'xiaozhushou:qianchuan:v1', 'performance', store, archiveDate, period
    ]);
    const archive = (end, collectedAt, gmv) => ({
        startDate, endDate: end, collectedAt,
        rows: [{ date: startDate, time: '09:00:00', cost: 10, gmv, refundRate1h: 0 }]
    });
    const expected = archive(endDate, '2026-12-03T08:00:00Z', 200);
    const newerWrongRange = archive(date, '2026-12-05T08:00:00Z', 400);
    const fallback = archive('2026-12-02', '2026-12-04T08:00:00Z', 100);
    const { collectedAt, ...expectedData } = expected;
    const { collectedAt: fallbackCollectedAt, ...fallbackData } = fallback;
    const requests = [];
    const { nodes, markup, qc } = mountQianchuanPanel(new Map([
        [archiveKey(shop, '2026-12-04', 'exact'), expected],
        [archiveKey(shop, date, 'newer'), newerWrongRange],
        [archiveKey(otherShop, '2026-12-02', 'other-range'), fallback],
        [JSON.stringify(['xiaozhushou:qianchuan:v1', 'materials', shop, date, '']), { rows: [{ id: 'm' }] }]
    ]), null, {
        request(options) {
            requests.push(options);
            confirmLiveUpload(options);
        }
    });

    nodes.get('liveTab').onclick();
    nodes.get('liveEndDate').value = endDate;
    nodes.get('liveEndDate').onchange();
    const sync = nodes.get('liveSync');
    assert.match(markup, /id="liveSync"/);
    assert.equal(Boolean(nodes.get('liveEnabled').checked), false);
    assert.equal(sync.disabled, false);
    assert.match(mountedText(nodes.get('liveResults')), /2026-12-01 至 2026-12-03/);
    assert.match(mountedText(nodes.get('liveResults')), /2026-12-01 至 2026-12-02/);

    await sync.onclick();

    assert.ok(requests.every(({ method, url }) =>
        method === 'POST' && url === 'http://127.0.0.1:28888/api/qianchuan/live-performance'));
    const bodies = new Map(requests.map(({ data }) => {
        const payload = JSON.parse(data);
        return [payload.shop, payload];
    }));
    assert.equal(requests.length, 2);
    assert.deepEqual(bodies.get(shop), { shop, date: '2026-12-04', collectedAt, data: expectedData });
    assert.deepEqual(bodies.get(otherShop), {
        shop: otherShop, date: '2026-12-02', collectedAt: fallbackCollectedAt, data: fallbackData
    });
    assert.equal(sync.disabled, false);
    assert.match(mountedText(nodes.get('liveResults')), /已同步/);

    qc.writeJob({ ...job, type: 'performance', startDate, endDate, shopIndex: 0, shops: [shop] });
    nodes.get('productTab').onclick();
    nodes.get('liveTab').onclick();
    assert.equal(sync.disabled, true);
});

test('live sync can retry a paused vault upload without losing the CSV download', async (t) => {
    const empty = mountQianchuanPanel();
    empty.nodes.get('liveTab').onclick();
    assert.equal(empty.nodes.get('liveSync').disabled, true);

    const report = {
        startDate: date, endDate: date, collectedAt: '2026-12-05T08:00:00Z',
        rows: [{ date, time: '09:00:00', cost: 10, gmv: 200, refundRate1h: 0 }]
    };
    const key = JSON.stringify(['xiaozhushou:qianchuan:v1', 'performance', shop, date, '']);
    const requests = [];
    const downloads = [];
    const { nodes, status, positions } = mountQianchuanPanel(new Map([[key, report]]), {
        ...job, type: 'performance', startDate: date, endDate: date, paused: true, shops: [shop]
    }, {
        request: (options) => requests.push(options),
        onDownload: (link) => {
            downloads.push({ name: link.download, csv: resolveObjectURL(link.href).text() });
            t.after(() => URL.revokeObjectURL(link.href));
        }
    });

    const sync = nodes.get('liveSync');
    assert.equal(sync.disabled, false);
    assert.match(mountedText(nodes.get('liveResults')), /待同步/);
    const first = sync.onclick();
    await new Promise(setImmediate);
    assert.equal(sync.disabled, true);
    assert.equal(requests.length, 1);
    await sync.onclick();
    assert.equal(requests.length, 1);
    requests[0].onload({ status: 503 });
    await first;
    assert.equal(sync.disabled, false);
    assert.match(status.textContent, /HTTP 503/);
    assert.match(mountedText(nodes.get('liveResults')), /同步失败/);

    const download = nodes.get('liveResults').children.flatMap((row) => row.children.flatMap((part) => part.children))
        .find((button) => button['aria-label'] === '下载明细 ' + shop);
    assert.equal(download.disabled, false);
    download.onclick();
    assert.match(downloads[0].name, /\.csv$/);
    assert.match(await downloads[0].csv, /2026-12-05,09:00:00,10,200,0%/);

    const retry = sync.onclick();
    await new Promise(setImmediate);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].data, requests[0].data);
    confirmLiveUpload(requests[1]);
    await retry;
    assert.equal(sync.disabled, false);
    assert.match(mountedText(nodes.get('liveResults')), /已同步/);

    const resend = sync.onclick();
    await new Promise(setImmediate);
    assert.equal(requests.length, 3);
    confirmLiveUpload(requests[2], 'up-to-date');
    await resend;
    assert.equal(sync.disabled, false);
    assert.match(mountedText(nodes.get('liveResults')), /已同步/);
    assert.deepEqual(plain(positions.get(key).rows), report.rows);
});

test('restores a paused job with its saved collection range', () => {
    const { nodes, shortcut } = mountQianchuanPanel(new Map(), {
        ...job, date: '2026-12-04', startDate: '2026-12-01', endDate: '2026-12-02',
        paused: true, shops: [shop]
    });
    assert.equal(nodes.get('archiveDate').value, '2026-12-04');
    assert.equal(nodes.get('startDate').value, '2026-12-01');
    assert.equal(nodes.get('endDate').value, '2026-12-02');
    assert.equal(shortcut.attributes.get('aria-pressed'), 'false');
});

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

test('defaults concurrency to ten while preserving active jobs and custom settings', () => {
    const settingsKey = 'xiaozhushou:qianchuan:v1:settings';
    const settingsFor = (concurrency) => new Map([[settingsKey, { concurrency }]]);
    function assertNextJob({ nodes, qc, timers }, expected) {
        assert.equal(nodes.get('concurrency').value, expected);
        nodes.get('batch').onclick();
        assert.equal(qc.readJob().concurrency, expected);
        nodes.get('stop').onclick();
        for (const callback of timers) callback();
    }

    assertNextJob(mountQianchuanPanel(), 10);
    assertNextJob(mountQianchuanPanel(settingsFor(5)), 10);
    assertNextJob(mountQianchuanPanel(settingsFor(8)), 8);

    const resumed = mountQianchuanPanel(settingsFor(5), { ...job, paused: true, shops: [shop], concurrency: 5 });
    assert.equal(resumed.nodes.get('concurrency').value, 5);
    assert.equal(resumed.qc.readJob().concurrency, 5);
    resumed.nodes.get('stop').onclick();
    assertNextJob(resumed, 10);

    const settings = new Map();
    const input = mountQianchuanPanel(settings).nodes.get('concurrency');
    input.value = '5';
    input.onchange();
    assert.equal(settings.get(settingsKey).concurrency, 5);
    assert.equal(settings.get(settingsKey).concurrencyDefault, 10);
    assertNextJob(mountQianchuanPanel(settings), 5);
});

test('defaults fresh tasks to full audience and keeps the groups-only scope on an active task only', () => {
    const settingsKey = 'xiaozhushou:qianchuan:v1:settings';
    const settings = new Map([[settingsKey, { audienceScope: 'groups', concurrency: 8 }]]);
    const { nodes, qc, timers } = mountQianchuanPanel(settings);
    const scope = nodes.get('audienceScope');
    assert.equal(scope.value, 'full');
    assert.equal(nodes.get('concurrency').value, 8);

    scope.value = 'groups';
    nodes.get('batch').onclick();
    const active = qc.readJob();
    assert.equal(active.audienceScope, 'groups');
    assert.equal(Object.hasOwn(settings.get(settingsKey), 'audienceScope'), false);
    nodes.get('stop').onclick();
    assert.equal(scope.value, 'full');
    assert.equal(qc.readJob(), null);
    for (const callback of timers) callback();

    for (const audienceScope of ['full', 'groups', undefined]) {
        const resumed = mountQianchuanPanel(settings, { ...active, paused: true, audienceScope });
        assert.equal(resumed.nodes.get('audienceScope').value, audienceScope ?? 'full');
    }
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

const crowdDataSet = 'roi2_video_material_analysis_crow';
const crowdDimensions = ['user_group_label_name', 'age', 'gender', 'province_name', 'city_name'];
const crowdMetrics = [
    'product_show_count_for_audience', 'total_pay_order_gmv_include_coupon_for_roi2', 'product_click_count_for_audience'
];

function crowdResponse(body, labels = ['Z世代']) {
    const [dimension] = body.Dimensions;
    const [metric] = body.Metrics;
    const amount = metric === 'total_pay_order_gmv_include_coupon_for_roi2';
    const value = { Value: amount ? 1437.2 : 1437, ValueStr: amount ? '1,437.20' : '1,437' };
    const total = Number((value.Value * labels.length).toFixed(2));
    const displayTotal = total.toLocaleString('en-US', { minimumFractionDigits: amount ? 2 : 0 });
    return { status_code: 0, data: { StatsData: {
        TotalCount: String(labels.length),
        Totals: { [metric]: { Value: total, ValueStr: displayTotal } },
        Rows: labels.map((label) => ({
            Dimensions: { [dimension]: { Value: label === 'Z世代' ? 'genz' : label, ValueStr: label } },
            Metrics: { [metric]: value },
            Fields: { token: 'do-not-archive' }
        }))
    } } };
}

function materialHarness(rows, {
    failedOffset, xhr, archiveDay = date, startDate = date, endDate = date, metrics, rowsByDay = {}, failedDay, fetchDaily,
    fetchCrowd = (body) => Response.json(crowdResponse(body)), batch = false, concurrency = 1, audienceScope, observeStatus
} = {}) {
    const calls = [];
    const crowdCalls = [];
    const associationCalls = [];
    let now = Date.now();
    const totals = { stat_cost_for_roi2: { Value: 36.3, ValueStr: '36.30', Unit: '元' }, Unknown: null };
    const selects = {
        '[role=tab]': [element('视频素材', { getAttribute: () => 'true' })],
        label: [element('推商品', { querySelector: () => ({ checked: true }) })],
        '.qc-navigator-account .shop-name:not(.gray)': [element(shop)]
    };
    const qc = setup({ querySelectorAll: (selector) => selects[selector] || [] }, {
        GM_setValue() {},
        observeStatus,
        Date: class extends Date { static now() { return now; } },
        setTimeout(callback, delay) {
            const deadline = now + delay;
            return setImmediate(() => {
                now = Math.max(now, deadline);
                callback();
            });
        },
        clearTimeout: clearImmediate,
        window: {
            ...(xhr ? { XMLHttpRequest: xhr } : {}),
            async fetch(input, options) {
                const request = new Request(input, options);
                const body = await request.json();
                if (body.DataSetKey === crowdDataSet) {
                    crowdCalls.push({ receiver: this, request, body, at: now });
                    return fetchCrowd(body);
                }
                if (body.DataSetKey === 'roi2_product_analysis') {
                    associationCalls.push(body);
                    return Response.json(materialResponse([], {}, 0, 0));
                }
                calls.push({ receiver: this, request, body, at: now });
                const { Offset: offset, Limit: limit } = body.PageParams;
                const day = body.StartTime.slice(0, 10);
                const isSingleDay = day === body.EndTime.slice(0, 10);
                if (isSingleDay && fetchDaily) return fetchDaily({ day, offset, limit, qc });
                if (limit === 100 && (offset === failedOffset || (isSingleDay && day === failedDay))) {
                    return new Response(null, { status: 503 });
                }
                const data = isSingleDay ? rowsByDay[day] ?? rows : rows;
                return Response.json(materialResponse(data, totals, offset, limit));
            }
        }
    });
    const materialJob = {
        ...job, type: batch ? 'batch' : 'materials', phase: 'materials', date: archiveDay, startDate, endDate,
        concurrency, audienceScope, errors: []
    };
    qc.writeJob(materialJob);
    const template = {
        DataSetKey: 'roi2_video_material_analysis', reqFrom: 'roi2_material_list',
        refer: 'ecp,1234567890123456,1234567890123457',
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
    const capture = (body = template, urlAccount = account) => qc.page.fetch(new Request(`${endpoint}?aavid=${urlAccount}&reqFrom=roi2_material_list&gfversion=2&msToken=fixture`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Template-Test': 'preserve' }, body: JSON.stringify(body)
    }));
    return { page: qc.page, records: qc.records, endpoint, calls, crowdCalls, associationCalls, capture, template, totals,
        errors: materialJob.errors, collect: () => qc.collectMaterials(materialJob, shop, account) };
}

test('replays all material pages for the selected day and preserves raw row order', async () => {
    const rows = Array.from({ length: 205 }, (_, index) => ({
        Dimensions: { material_id: { Value: String(7700000000000000001n + BigInt(index)) } },
        Metrics: { stat_cost_for_roi2: { Value: index, ValueStr: String(index) } },
        Extra: { index }
    }));
    rows[100].Dimensions.material_id = rows[0].Dimensions.material_id;
    rows[204] = { Extra: { index: 204, isMissingMaterialId: true } };
    const { page, calls, crowdCalls, capture, template, totals, collect } = materialHarness(rows, { concurrency: 10 });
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
    assert.equal(materials.audienceTrendEndDate, '2026-12-04');
    assert.deepEqual(plain(materials.dailyAudience).map(({ date }) => date), ['2026-12-02', '2026-12-03', '2026-12-04']);
    assert.equal(materials.total, '205');
    assert.equal(materials.audience.length, 50);
    assert.equal(crowdCalls.length, 50 * 4 * 15);
    assert.deepEqual(plain(materials.totals), totals);
    assert.equal(materials.rows.length, rows.length);
    for (const [index, row] of rows.entries()) {
        assert.deepEqual(plain(materials.rows[index]), row, `raw row ${index}`);
    }
});

test('replays the selected historical material range and accepts an empty result', async () => {
    const startDate = '2026-11-29';
    const endDate = '2026-12-02';
    const { calls, crowdCalls, capture, collect } = materialHarness([], {
        archiveDay: '2026-12-03', startDate, endDate
    });
    await capture();
    const materials = await collect();
    assert.equal(materials.startDate, startDate);
    assert.equal(materials.endDate, endDate);
    assert.equal(materials.rows.length, 0);
    assert.equal(materials.audience, undefined);
    assert.equal(materials.dailyAudience, undefined);
    assert.equal(materials.audienceTrendEndDate, undefined);
    assert.equal(crowdCalls.length, 0);
    assert.equal(calls[1].body.StartTime, startDate + ' 00:00:00');
    assert.equal(calls[1].body.EndTime, endDate + ' 23:59:59');
});

test('collects all five audience dimensions over the range and each trend day for the top 50 materials', async () => {
    const idAt = (index) => String(7700000000000000000n + BigInt(index));
    const row = (id, spend, products = 1) => ({
        Dimensions: { material_id: { Value: id } },
        Metrics: { stat_cost_for_roi2: { Value: spend }, material_related_product_cnt: { Value: products } }
    });
    const rows = Array.from({ length: 104 }, (_, index) => row(idAt(index), index + 1));
    rows[24] = row(idAt(103), 104.5, 0);
    rows[100] = row(undefined, 900);
    rows[102] = row(idAt(102), 103, 0);
    const startDate = '2026-12-01';
    const endDate = '2026-12-04';
    const { page, calls, crowdCalls, associationCalls, capture, collect } = materialHarness(rows, {
        startDate, endDate, batch: true, concurrency: 10,
        fetchCrowd(body) {
            const id = body.Filters.Conditions.find(({ Field }) => Field === 'material_id').Values[0];
            if (id === idAt(103) && body.StartTime.startsWith(startDate)
                && body.reqFrom === 'province_name' && body.Metrics[0] === crowdMetrics[0]) {
                return new Response(null, { status: 503 });
            }
            if (id === idAt(102) && body.reqFrom === 'gender' && body.Metrics[0] === crowdMetrics[2]) {
                return Response.json(materialResponse([], {}, 0, 0));
            }
            if (id === idAt(103) && body.StartTime === '2026-12-03 00:00:00' && body.Metrics[0] === crowdMetrics[0]) {
                return new Response(null, { status: 503 });
            }
            return Response.json(crowdResponse(body));
        }
    });
    await capture();
    const { audience, dailyAudience, audienceTrendEndDate } = plain(await collect());
    const expectedIds = Array.from({ length: 51 }, (_, offset) => 103 - offset)
        .filter((index) => index !== 100).map(idAt);
    assert.deepEqual(audience.map(({ id }) => id), expectedIds);
    assert.ok(calls.some(({ body }) => body.PageParams.Offset === 100));
    const isBaseRange = ({ body }) => body.StartTime === startDate + ' 00:00:00' && body.EndTime === endDate + ' 23:59:59';
    const rangeCalls = crowdCalls.filter(isBaseRange);
    const dailyCalls = crowdCalls.filter((call) => !isBaseRange(call));
    assert.equal(rangeCalls.length, 50 * 15);
    assert.equal(dailyCalls.length, 50 * 3 * 15);
    assert.deepEqual(associationCalls.map((body) => body.Filters.Conditions.find(({ Field }) => Field === 'material_id').Values[0]),
        [...expectedIds.filter((id) => id !== idAt(102)), idAt(52)]);

    const requestedPairs = new Map(expectedIds.map((id) => [id, []]));
    for (const { receiver, request, body } of rangeCalls) {
        const [dimension] = body.Dimensions;
        const [metric] = body.Metrics;
        const id = body.Filters.Conditions.find(({ Field }) => Field === 'material_id').Values[0];
        requestedPairs.get(id).push(`${dimension}/${metric}`);
        assert.equal(receiver, page);
        assert.equal(request.credentials, 'include');
        assert.equal(request.headers.get('X-Template-Test'), 'preserve');
        const url = new URL(request.url);
        assert.equal(url.searchParams.get('aavid'), account);
        assert.equal(url.searchParams.get('reqFrom'), dimension);
        assert.equal(url.searchParams.get('gfversion'), '2');
        assert.equal(url.searchParams.has('msToken'), false);
        assert.equal(body.reqFrom, dimension);
        assert.equal(body.refer, 'ecp,1234567890123456,7405153070042087450');
        assert.equal(body.StartTime, startDate + ' 00:00:00');
        assert.equal(body.EndTime, endDate + ' 23:59:59');
        assert.equal(body.PageParams, undefined);
        assert.deepEqual(body.OrderBy, [{ Field: metric, Type: 2 }]);
        assert.equal(body.Filters.ConditionRelationshipType, 1);
        assert.deepEqual(Object.fromEntries(body.Filters.Conditions.map(({ Field, Operator, Values }) => [Field, { Operator, Values }])), {
            advertiser_id: { Operator: 7, Values: [account] },
            marketing_goal: { Operator: 7, Values: ['1'] },
            material_type: { Operator: 7, Values: ['3'] },
            material_id: { Operator: 7, Values: [id] }
        });
    }
    const expectedPairs = crowdDimensions.flatMap((dimension) => crowdMetrics.map((metric) => `${dimension}/${metric}`)).sort();
    for (const pairs of requestedPairs.values()) assert.deepEqual(pairs.sort(), expectedPairs);
    assert.equal(audience[0].reports.length, 14);
    assert.equal(audience[1].reports.length, 15);
    assert.deepEqual(audience[0].reports.find(({ dimension, metric }) => dimension === 'user_group_label_name' && metric === crowdMetrics[1]), {
        dimension: 'user_group_label_name', metric: crowdMetrics[1],
        rows: [{ key: 'genz', label: 'Z世代', value: 1437.2, displayValue: '1,437.20' }],
        total: { value: 1437.2, displayValue: '1,437.20' }, totalCount: 1
    });
    assert.deepEqual(audience[1].reports.find(({ dimension, metric }) => dimension === 'gender' && metric === crowdMetrics[2]), {
        dimension: 'gender', metric: crowdMetrics[2], rows: [], total: null, totalCount: 0
    });
    assert.equal(audienceTrendEndDate, '2026-12-04');
    assert.deepEqual(dailyAudience.map(({ date }) => date), ['2026-12-02', '2026-12-03', '2026-12-04']);
    for (const { date, items } of dailyAudience) {
        assert.deepEqual(items.map(({ id }) => id), expectedIds);
        const calls = dailyCalls.filter(({ body }) => body.StartTime === date + ' 00:00:00');
        assert.equal(calls.length, 50 * 15);
        for (const { body } of calls) {
            assert.equal(body.EndTime, date + ' 23:59:59');
            assert.deepEqual(body.Dimensions, [body.reqFrom]);
        }
        for (const { id, reports } of items) {
            const expectedMetrics = date === '2026-12-03' && id === idAt(103) ? crowdMetrics.slice(1) : crowdMetrics;
            assert.deepEqual(reports.map(({ metric, dimension }) => [metric, dimension]),
                expectedMetrics.flatMap(metric => crowdDimensions.map(dimension => [metric, dimension])));
            assert.equal(reports[0].rows[0].label, 'Z世代');
        }
    }
    assert.doesNotMatch(JSON.stringify(audience), /do-not-archive/);
    assert.doesNotMatch(JSON.stringify(dailyAudience), /do-not-archive/);
});

test('completes paged city reports with the original total and preserves numeric audience keys and zero values', async () => {
    const { capture, collect, crowdCalls } = materialHarness([{ Dimensions: { material_id: { Value: '123' } } }], {
        audienceScope: 'full',
        fetchCrowd(body) {
            const cities = ['杭州', '南京', '石家庄', '苏州', '厦门'];
            const result = crowdResponse(body, body.reqFrom === 'city_name' ? cities : undefined);
            const stats = result.data.StatsData;
            if (body.reqFrom === 'city_name') {
                const offset = body.PageParams?.Offset ?? 0;
                stats.Rows = stats.Rows.slice(offset, offset + 2);
                stats.PageParams = { Offset: String(offset) };
                if (offset) delete stats.Totals;
                if (offset === 4) delete stats.TotalCount;
            } else if (body.reqFrom === 'gender') {
                stats.Rows[0].Dimensions.gender = { Value: 2, ValueStr: '女' };
            } else if (body.reqFrom === 'age') {
                stats.Rows[0].Dimensions.age = { Value: 0, ValueStr: '  ' };
                stats.Rows[0].Metrics[body.Metrics[0]] = { Value: 0, ValueStr: '' };
            }
            return Response.json(result);
        }
    });
    await capture();
    const { audience: [{ reports }] } = plain(await collect());
    assert.equal(reports.length, 15);
    const report = dimension => reports.find(r => r.dimension === dimension && r.metric === crowdMetrics[0]);
    assert.deepEqual(report('gender').rows[0], { key: '2', label: '女', value: 1437, displayValue: '1,437' });
    assert.deepEqual(report('age').rows[0], { key: '0', label: '0', value: 0, displayValue: '0' });
    assert.deepEqual(report('city_name').rows.map(row => row.label), ['杭州', '南京', '石家庄', '苏州', '厦门']);
    assert.deepEqual(report('city_name').total, { value: 7185, displayValue: '7,185' });
    const pages = crowdCalls.filter(({ body }) => body.StartTime.startsWith(date)
        && body.reqFrom === 'city_name' && body.Metrics[0] === crowdMetrics[0]);
    assert.deepEqual(pages.map(({ body }) => body.PageParams), [undefined, { Offset: 2, Limit: 2 }, { Offset: 4, Limit: 2 }]);
    assert.ok(crowdCalls.slice(1).every(({ at }, i) => at - crowdCalls[i].at >= 300));
});

test('drops only the affected audience reports when a page repeats, ends early or changes its offset or count', async () => {
    const messages = [];
    const { capture, collect, crowdCalls } = materialHarness([{ Dimensions: { material_id: { Value: '123' } } }], {
        observeStatus: message => messages.push(message),
        fetchCrowd(body) {
            const dimension = body.reqFrom;
            if (!body.StartTime.startsWith(date) || dimension === 'user_group_label_name' || body.Metrics[0] !== crowdMetrics[0]) {
                return Response.json(crowdResponse(body));
            }
            const result = crowdResponse(body, ['甲', '乙']);
            const stats = result.data.StatsData;
            if (!body.PageParams || dimension === 'city_name') stats.Rows.pop();
            else {
                stats.Rows.shift();
                if (dimension === 'age') result.data.pagination = { offset: 0 };
                if (dimension === 'gender') stats.Rows = [];
                if (dimension === 'province_name') stats.TotalCount = 3;
            }
            return Response.json(result);
        }
    });
    await capture();
    const { audience: [{ reports }] } = plain(await collect());
    assert.equal(crowdCalls.filter(({ body }) => body.PageParams).length, 4);
    assert.equal(reports.length, 11);
    assert.deepEqual(reports.filter(r => r.metric === crowdMetrics[0]).map(r => r.dimension), ['user_group_label_name']);
    assert.ok(messages.at(-1).includes('失败 4'));
});

for (const foreignOffset of [0, 1]) {
    test('rejects the material archive when another account owns audience page ' + (foreignOffset + 1), async () => {
        const { capture, collect, crowdCalls } = materialHarness([{ Dimensions: { material_id: { Value: '123' } } }], {
            fetchCrowd(body) {
                if (body.reqFrom !== 'city_name') return Response.json(crowdResponse(body));
                const offset = body.PageParams?.Offset ?? 0;
                const result = crowdResponse(body, ['杭州', '南京']);
                const stats = result.data.StatsData;
                stats.Rows = [stats.Rows[offset]];
                stats.Rows[0].Dimensions.advertiser_id = { Value: offset === foreignOffset ? '999' : account };
                if (offset) stats.TotalCount = 3;
                return Response.json(result);
            }
        });
        await capture();
        await assert.rejects(collect(), /账户/);
        assert.equal(crowdCalls.at(-1).body.reqFrom, 'city_name');
        assert.equal(crowdCalls.filter(({ body }) => body.reqFrom === 'city_name').length, foreignOffset + 1);
    });
}

test('stops audience pagination before the next page when the active account changes', async () => {
    const { capture, collect, crowdCalls, page } = materialHarness([{ Dimensions: { material_id: { Value: '123' } } }], {
        fetchCrowd(body) {
            if (body.reqFrom !== 'city_name') return Response.json(crowdResponse(body));
            const result = crowdResponse(body, ['杭州', '南京', '厦门']);
            result.data.StatsData.Rows = [result.data.StatsData.Rows[body.PageParams?.Offset ?? 0]];
            if (body.PageParams) page.location.searchParams.set('aavid', '999');
            return Response.json(result);
        }
    });
    await capture();
    await assert.rejects(collect(), /账户已切换/);
    assert.equal(crowdCalls.filter(({ body }) => body.reqFrom === 'city_name').length, 2);
});

test('limits fast audience collection to the eight groups for the top 50 materials in all four periods', async () => {
    const labels = ['Z世代', '小镇青年', '新锐白领', '都市蓝领', '资深中产', '小镇中老年', '都市银发', '精致妈妈'];
    const rows = Array.from({ length: 51 }, (_, index) => ({
        Dimensions: { material_id: { Value: String(7700000000000000000n + BigInt(index)) } },
        Metrics: { stat_cost_for_roi2: { Value: index } }
    }));
    const ids = rows.slice(1).reverse().map((row) => row.Dimensions.material_id.Value);
    const { capture, collect, crowdCalls } = materialHarness(rows, {
        startDate: '2026-12-01', audienceScope: 'groups', concurrency: 10,
        fetchCrowd: (body) => Response.json(crowdResponse(body, labels))
    });
    await capture();
    const { audience, dailyAudience, audienceTrendEndDate } = plain(await collect());
    assert.equal(audienceTrendEndDate, '2026-12-04');
    assert.deepEqual(dailyAudience.map(({ date }) => date), ['2026-12-02', '2026-12-03', '2026-12-04']);
    assert.equal(crowdCalls.length, 50 * 4 * crowdMetrics.length);
    for (const { body } of crowdCalls) assert.deepEqual(body.Dimensions, ['user_group_label_name']);
    for (const items of [audience, ...dailyAudience.map(({ items }) => items)]) {
        assert.deepEqual(items.map(({ id }) => id), ids);
        for (const { reports } of items) {
            assert.deepEqual(reports.map(({ metric }) => metric), crowdMetrics);
            for (const report of reports) {
                assert.equal(report.totalCount, labels.length);
                assert.deepEqual(report.rows.map(({ label }) => label), labels);
            }
        }
    }
});

test('uses the latest available audience data and reuses an overlapping single-day capture', async () => {
    const latest = '2026-12-03';
    const unavailable = '2026-12-04';
    const idFor = (index) => String(7700000000000000000n + BigInt(index));
    const rows = [1, 2].map((index) => ({
        Dimensions: { material_id: { Value: idFor(index) } },
        Metrics: { stat_cost_for_roi2: { Value: index } }
    }));
    const materialId = (body) => body.Filters.Conditions.find(({ Field }) => Field === 'material_id').Values[0];
    const { capture, collect, crowdCalls } = materialHarness(rows, {
        archiveDay: date, startDate: latest, endDate: latest, audienceScope: 'groups',
        fetchCrowd(body) {
            const day = body.StartTime.slice(0, 10);
            let labels = ['Z世代'];
            if (body.Metrics[0] === crowdMetrics[0] && materialId(body) === idFor(2)) {
                if (day === unavailable) labels = ['未知人群'];
                if (day === latest) labels = [];
            } else if (day === unavailable) {
                labels = [];
            }
            return Response.json(crowdResponse(body, labels));
        }
    });
    await capture();
    const result = plain(await collect());
    assert.equal(result.audienceTrendEndDate, latest);
    assert.deepEqual(result.dailyAudience.map(({ date }) => date), ['2026-12-01', '2026-12-02', latest]);
    assert.deepEqual(result.audience, result.dailyAudience.at(-1).items);
    for (const { items } of result.dailyAudience) {
        assert.deepEqual(items.map(({ id }) => id), [idFor(2), idFor(1)]);
        for (const { reports } of items) assert.deepEqual(reports.map(({ metric }) => metric), crowdMetrics);
    }

    const requestKeys = crowdCalls.map(({ body }) => [
        body.StartTime, body.EndTime, materialId(body), body.Dimensions[0], body.Metrics[0]
    ].join('/'));
    assert.equal(requestKeys.length, rows.length * (3 * crowdMetrics.length + 1));
    assert.equal(new Set(requestKeys).size, requestKeys.length);
    const probes = crowdCalls.slice(0, 4).map(({ body }) => [body.StartTime, materialId(body), body.Metrics[0]]);
    assert.deepEqual(probes, [unavailable, latest].flatMap((day) => [idFor(2), idFor(1)]
        .map((id) => [day + ' 00:00:00', id, crowdMetrics[0]])));
    for (const { body } of crowdCalls) assert.equal(body.EndTime, body.StartTime.slice(0, 10) + ' 23:59:59');
});

test('deduplicates every audience dimension when a one-day range overlaps a daily report', async () => {
    const { capture, collect, crowdCalls } = materialHarness([{ Dimensions: { material_id: { Value: '123' } } }], {
        startDate: '2026-12-04', endDate: '2026-12-04', audienceScope: 'full'
    });
    await capture();
    const { audience, dailyAudience } = plain(await collect());
    assert.deepEqual(dailyAudience[2].items, audience);
    assert.equal(crowdCalls.length, 45);
    assert.equal(new Set(crowdCalls.map(({ body }) => [body.StartTime, body.reqFrom, body.Metrics[0]].join('/'))).size, 45);
});

test('continues material audience requests around a slow response without changing report order', async () => {
    const id = '7700000000000000001';
    const { promise: firstResponse, resolve: releaseFirst } = Promise.withResolvers();
    let started = 0;
    let baseStarted = 0;
    let pending = 0;
    let peak = 0;
    let firstPending = false;
    let continuedWhileFirstPending = false;
    const statuses = [];
    const { capture, collect } = materialHarness([{ Dimensions: { material_id: { Value: id } } }], {
        concurrency: 2,
        observeStatus: (message) => statuses.push(message),
        async fetchCrowd(body) {
            started++;
            const baseIndex = body.StartTime === date + ' 00:00:00' ? baseStarted++ : -1;
            pending++;
            peak = Math.max(peak, pending);
            try {
                if (baseIndex === 0) {
                    firstPending = true;
                    await firstResponse;
                    firstPending = false;
                }
                if (baseIndex >= 2 && firstPending) continuedWhileFirstPending = true;
                return Response.json(crowdResponse(body));
            } finally {
                pending--;
            }
        }
    });
    await capture();
    const collection = collect();
    let archive;
    try {
        for (let turn = 0; turn < 30 && !continuedWhileFirstPending; turn++) await new Promise(setImmediate);
        assert.equal(continuedWhileFirstPending, true, 'the freed lane should start a third request');
        assert.ok(statuses.some((message) => message.includes('素材人群 2/60 ')), 'progress should update after the first base result');
    } finally {
        releaseFirst();
        archive = await collection;
    }
    const { audience } = plain(archive);
    assert.equal(peak, 2);
    assert.equal(started, 60);
    assert.deepEqual(audience.map(({ id }) => id), [id]);
    assert.deepEqual(audience[0].reports.map(({ metric, dimension }) => [metric, dimension]),
        crowdMetrics.flatMap((metric) => crowdDimensions.map((dimension) => [metric, dimension])));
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
    const { calls, capture, collect, errors } = materialHarness([row(90)], {
        startDate: '2026-12-01', endDate: '2026-12-04', metrics: [...dailyFields, 'video_like_count_for_roi2'],
        rowsByDay: { '2026-12-04': [row(12)] }, failedDay: '2026-12-03'
    });
    await capture();
    const result = plain(await collect());
    assert.equal(result.rows[0].Metrics.stat_cost_for_roi2.Value, 90);
    assert.deepEqual(result.dailyMetrics, [{
        date: '2026-12-04', items: [{ id, metrics: { stat_cost_for_roi2: { Value: 12 } } }]
    }]);
    assert.deepEqual(result.dailyAudience.map(({ date }) => date), ['2026-12-02', '2026-12-03', '2026-12-04']);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /2026-12-03.*503/);
    assert.deepEqual(calls.slice(2).map(({ body }) => [body.StartTime, body.EndTime, body.Metrics]), [
        ['2026-12-03 00:00:00', '2026-12-03 23:59:59', dailyFields],
        ['2026-12-03 00:00:00', '2026-12-03 23:59:59', dailyFields],
        ['2026-12-03 00:00:00', '2026-12-03 23:59:59', dailyFields],
        ['2026-12-04 00:00:00', '2026-12-04 23:59:59', dailyFields]
    ]);
});

test('restarts a failed material day from page one with backoff and lower parallelism, keeping only the final attempt', async () => {
    const row = (index, cost) => ({
        Dimensions: { material_id: { Value: String(index) } }, Metrics: { stat_cost_for_roi2: { Value: cost } }
    });
    const peaks = [];
    let active = 0;
    let attempt = 0;
    const { capture, collect, calls, errors } = materialHarness([row(1, 100)], {
        startDate: '2026-12-04', concurrency: 10,
        async fetchDaily({ day, offset, limit }) {
            if (day !== date) return Response.json(materialResponse([row(1, 50)], {}, offset, limit));
            if (!offset) {
                attempt++;
                peaks.push(0);
            }
            peaks[attempt - 1] = Math.max(peaks[attempt - 1], ++active);
            await new Promise(setImmediate);
            active--;
            if (offset === 200 && attempt === 1) return new Response(null, { status: 503 });
            const start = offset === 200 && attempt === 2 ? 0 : offset;
            const rows = Array.from({ length: 401 }, (_, i) => row(i, attempt));
            const result = materialResponse(rows, {}, start, limit);
            if (start !== offset) {
                result.data.StatsData.Rows = result.data.StatsData.Rows.map(({ Dimensions, Metrics }) => ({ Metrics, Dimensions }));
            }
            return Response.json(result);
        }
    });
    await capture();
    const result = plain(await collect());
    assert.deepEqual(peaks, [4, 3, 1]);
    const todayCalls = calls.filter(({ body }) => body.StartTime.startsWith(date));
    const firstPages = todayCalls.flatMap(({ body }, index) => body.PageParams.Offset ? [] : [index]);
    const gaps = firstPages.slice(1).map(index => todayCalls[index].at - todayCalls[index - 1].at);
    assert.ok(gaps[0] > 0 && gaps[1] > gaps[0]);
    assert.deepEqual(result.dailyMetrics.map(({ date, items }) => [date, items.length]), [['2026-12-04', 1], [date, 401]]);
    assert.deepEqual(result.dailyMetrics[1].items.map(item => item.id), Array.from({ length: 401 }, (_, i) => String(i)));
    assert.ok(result.dailyMetrics[1].items.every(item => item.metrics.stat_cost_for_roi2.Value === 3));
    assert.deepEqual(errors, []);
});

test('accepts pages with the same ordered material IDs when their daily metrics differ', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({
        Dimensions: { material_id: { Value: String(i % 100) } },
        Metrics: { stat_cost_for_roi2: { Value: i } }
    }));
    const { capture, collect, errors } = materialHarness([rows[0]], { startDate: '2026-12-04', rowsByDay: { [date]: rows } });
    await capture();
    const { dailyMetrics } = plain(await collect());
    assert.deepEqual(errors, []);
    assert.deepEqual(dailyMetrics[1].items.filter(item => item.id === '0').map(item => item.metrics.stat_cost_for_roi2.Value), [0, 100]);
});

test('reports the day and service error code when an HTTP 200 material response keeps failing', async () => {
    const { capture, collect, errors } = materialHarness([{ Dimensions: { material_id: { Value: '123' } } }], {
        startDate: '2026-12-04',
        fetchDaily: ({ day }) => Response.json(day === date ? { status_code: 8123 } : materialResponse([], {}, 0, 100))
    });
    await capture();
    const { dailyMetrics } = plain(await collect());
    assert.deepEqual(dailyMetrics, [{ date: '2026-12-04', items: [] }]);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /2026-12-05.*8123/);
});

test('rejects changed totals, stale offsets and short pages for one material day without losing adjacent days', async () => {
    const rows = Array.from({ length: 102 }, (_, i) => ({ Dimensions: { material_id: { Value: String(i) } } }));
    let attempts = 0;
    const { capture, collect, errors } = materialHarness([rows[0]], {
        startDate: '2026-12-03',
        fetchDaily({ day, offset, limit }) {
            const result = materialResponse(rows, {}, offset, limit);
            if (day === '2026-12-04' && offset) {
                attempts++;
                if (attempts === 1) result.data.StatsData.TotalCount = '103';
                if (attempts === 2) result.data.pagination = { offset: 0 };
                if (attempts === 3) result.data.StatsData.Rows.pop();
            }
            return Response.json(result);
        }
    });
    await capture();
    const result = plain(await collect());
    assert.equal(attempts, 3);
    assert.deepEqual(result.dailyMetrics.map(day => day.date), ['2026-12-03', date]);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /2026-12-04.*分页/);
});

for (const [reason, interrupt, expected] of [
    ['stopped job', qc => qc.writeJob({ id: 'other' }), /已停止/],
    ['paused job', qc => qc.writeJob({ ...qc.readJob(), paused: true }), /已暂停/],
    ['changed account', qc => qc.page.location.searchParams.set('aavid', '999'), /账户/],
    ['foreign response', (_, row) => { row.Dimensions.advertiser_id = { Value: '999' }; }, /账户/]
]) {
    test('aborts daily material collection without retry on ' + reason, async () => {
        const row = { Dimensions: { material_id: { Value: '123' } } };
        const { capture, collect, calls, crowdCalls } = materialHarness([row], {
            startDate: '2026-12-04',
            fetchDaily({ qc }) {
                interrupt(qc, row);
                return Response.json(materialResponse([row], {}, 0, 100));
            }
        });
        await capture();
        await assert.rejects(collect(), expected);
        assert.equal(calls.length, 3);
        assert.equal(crowdCalls.length, 0);
    });
}

for (const status of [401, 403]) {
    test('stops daily material and audience requests on HTTP ' + status + ' even alongside another page failure', async () => {
        const rows = Array.from({ length: 201 }, (_, i) => ({ Dimensions: { material_id: { Value: String(i) } } }));
        const { capture, collect, calls, crowdCalls } = materialHarness([rows[0]], {
            startDate: '2026-12-04', concurrency: 3,
            fetchDaily({ offset, limit }) {
                if (!offset) return Response.json(materialResponse(rows, {}, offset, limit));
                return new Response(null, { status: offset === 100 ? 503 : status });
            }
        });
        await capture();
        await assert.rejects(collect(), new RegExp('HTTP ' + status));
        assert.deepEqual(calls.slice(2).map(({ body }) => body.PageParams.Offset), [0, 100, 200]);
        assert.equal(crowdCalls.length, 0);
    });
}

test('recognizes expired access in a successful HTTP response before trying the next day', async () => {
    const { capture, collect, calls, crowdCalls } = materialHarness([{ Dimensions: { material_id: { Value: '123' } } }], {
        startDate: '2026-12-04',
        fetchDaily: () => Response.json({ status_code: '401' })
    });
    await capture();
    await assert.rejects(collect(), /401/);
    assert.equal(calls.length, 3);
    assert.equal(crowdCalls.length, 0);
});

test('retries daily pages without material IDs instead of archiving an empty success', async () => {
    const { capture, collect, calls, errors } = materialHarness([{ Dimensions: { material_id: { Value: '123' } } }], {
        startDate: '2026-12-04',
        fetchDaily: ({ day }) => Response.json(materialResponse(day === date ? [{}] : [], {}, 0, 100))
    });
    await capture();
    const { dailyMetrics } = plain(await collect());
    assert.equal(calls.filter(({ body }) => body.StartTime.startsWith(date)).length, 3);
    assert.deepEqual(dailyMetrics, [{ date: '2026-12-04', items: [] }]);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /2026-12-05.*素材 ID/);
});

test('stops a material capture when a replay page fails', async () => {
    const { calls, crowdCalls, capture, collect } = materialHarness(Array.from({ length: 205 }, () => ({})), { failedOffset: 100 });
    await capture();
    await assert.rejects(collect(), /503/);
    assert.deepEqual(calls.slice(1).map(({ body }) => body.PageParams.Offset), [0, 100]);
    assert.equal(crowdCalls.length, 0);
});

test('replays native material XHR with its headers and credentials without recording replay responses', async () => {
    const rows = Array.from({ length: 101 }, (_, index) => ({ raw: index }));
    rows[0].Dimensions = { material_id: { Value: '7700000000000000001' } };
    const requests = [];
    const crowdRequests = [];
    class MockXhr extends EventTarget {
        headers = [];

        open(method, url, async) {
            this.opened = { method, url, async };
        }

        setRequestHeader(name, value) {
            this.headers.push([name, value]);
        }

        send(body) {
            const query = JSON.parse(body);
            const transport = { ...this.opened, headers: this.headers, withCredentials: this.withCredentials };
            this.status = 200;
            if (query.DataSetKey === crowdDataSet) {
                crowdRequests.push({ ...transport, dimension: query.Dimensions[0] });
                this.responseText = JSON.stringify(crowdResponse(query));
            } else {
                const { Offset: offset, Limit: limit } = query.PageParams;
                requests.push({ ...transport, offset, limit });
                this.responseText = JSON.stringify(materialResponse(rows, {}, offset, limit));
            }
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
    assert.equal(result.audience[0].reports.length, 15);
    assert.deepEqual(requests.slice(1), [0, 100].map((offset) => ({
        method: 'POST', url, async: true, headers, withCredentials: true, offset, limit: 100
    })));
    assert.equal(crowdRequests.length, 60);
    for (const { dimension, ...transport } of crowdRequests) {
        assert.deepEqual(transport, { method: 'POST', url: `${url}&reqFrom=${dimension}`, async: true, headers, withCredentials: true });
    }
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

function queueHarness({ type = 'batch', rejectUpload = () => false, materialAudience } = {}) {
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
                    return { startDate: activeJob.startDate, endDate: activeJob.endDate, rows: [], total: '0', ...materialAudience };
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

test('counts missing audience reports against the range and three full trend days', async () => {
    const items = (count) => [{ id: '123', reports: Array(count).fill({}) }];
    const batch = queueHarness({ materialAudience: {
        audience: items(15),
        dailyAudience: ['2026-12-02', '2026-12-03', '2026-12-04'].map((day, i) => ({ date: day, items: items(i ? 15 : 14) }))
    } });
    await batch.runDocument();
    await batch.runDocument();
    assert.deepEqual(plain(batch.state.errors), [shop + ' 素材人群已采集 59/60 项']);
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
