const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { CollectorServer } = require('../src/collector/server');

const day = '2026-12-06';
const earlier = '2026-12-06T04:00:00.000Z';
const later = '2026-12-06T05:00:00.000Z';
const shop = 'chikoku官方旗舰店';

function start(dataDir) {
    const server = new CollectorServer({ dataDir, port: 0 });
    return new Promise((resolve, reject) => {
        server.start((err, { port } = {}) => err ? reject(err) : resolve({
            server, url: `http://127.0.0.1:${port}/api/qianchuan/snapshots`
        }));
    });
}

function stop(server) {
    return new Promise(resolve => server.stop(resolve));
}

async function post(url, snapshot, origin = 'https://qianchuan.jinritemai.com') {
    return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', Origin: origin },
        body: JSON.stringify(snapshot)
    });
}

test('Qianchuan snapshots survive restart and separate archive metadata from business data', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-monitor-qianchuan-'));
    let active;
    const data = { items: [{
        id: '3840801307485143351',
        name: '推广视频',
        metrics: { statCostForOverallRoi2: { Value: 8, ValueStr: '8.00' } },
        dimensions: {
            a_bogus: 'private-token',
            info: '{"playUrl":"https://example.com/video?signature=private-link","cookie":"private-cookie"}'
        }
    }] };
    try {
        active = await start(dataDir);
        const saved = await post(active.url, { shop, date: day, kind: 'materials', collectedAt: later, data });
        assert.equal(saved.status, 200);
        assert.equal(saved.headers.get('Access-Control-Allow-Origin'), null);
        assert.deepEqual(await saved.json(), { status: 'ok', saved: true });
        const old = await post(active.url, { shop, date: day, kind: 'materials', collectedAt: earlier, data: { items: [] } });
        assert.deepEqual(await old.json(), { status: 'ok', saved: false });

        const foreign = await fetch(active.url, { headers: { Origin: 'https://outside.example' } });
        assert.equal(foreign.status, 403);
        assert.equal(foreign.headers.get('Access-Control-Allow-Origin'), null);
        const insecurePost = await post(active.url, { shop, date: day, kind: 'materials', collectedAt: later, data }, 'https://outside.example');
        assert.equal(insecurePost.status, 403);
        await stop(active.server);

        active = await start(dataDir);
        const index = await (await fetch(active.url)).json();
        assert.deepEqual(index, { snapshots: [{ shop, date: day, kind: 'materials', collectedAt: later }] });
        const response = await fetch(`${active.url}?date=${day}&shop=${encodeURIComponent(shop)}`);
        const details = await response.text();
        assert.doesNotMatch(details, /private-token|private-link|private-cookie/);
        const items = JSON.parse(details).snapshots[0].data.items;
        assert.equal(items[0].id, '3840801307485143351');
        assert.equal(items[0].metrics.statCostForOverallRoi2.ValueStr, '8.00');
        assert.equal(items[0].name, '推广视频');
        assert.deepEqual(await (await fetch(`${active.url}?date=2026-12-05`)).json(), { snapshots: [] });
    } finally {
        if (active?.server.server.listening) await stop(active.server);
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});

test('raw material snapshots keep the API row order and rows with duplicate or missing IDs', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-monitor-qianchuan-raw-'));
    const active = await start(dataDir);
    const id = { Value: '7700000000000000001' };
    const rows = [
        { Dimensions: { material_id: id }, Metrics: { stat_cost_for_roi2: { Value: 12 } } },
        { Dimensions: {}, Metrics: { stat_cost_for_roi2: { Value: 6 } } },
        { Dimensions: { material_id: id }, Metrics: { stat_cost_for_roi2: { Value: 2 } } }
    ];
    const totals = { stat_cost_for_roi2: { Value: 20 } };
    const data = { startDate: '2026-12-01', endDate: day, rows, total: '3', totals };
    try {
        const saved = await post(active.url, { shop, date: day, kind: 'materials', collectedAt: later, data });
        assert.deepEqual(await saved.json(), { status: 'ok', saved: true });
        const result = await (await fetch(`${active.url}?date=${day}`)).json();
        assert.deepEqual(result.snapshots[0].data, data);
    } finally {
        await stop(active.server);
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});

test('raw material snapshots round-trip optional audience reports', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-monitor-qianchuan-audience-'));
    const id = '7700000000000000001';
    const data = {
        startDate: '2026-12-01', endDate: day,
        rows: [{ Dimensions: { material_id: { Value: id } } }], total: '1', totals: {},
        audience: [{ id, reports: [
            {
                dimension: 'user_group_label_name', metric: 'product_show_count_for_audience',
                rows: [
                    { key: 'genz', label: 'Z世代', value: 1200, displayValue: '1,200' },
                    { key: '小镇青年', label: '小镇青年', value: 0, displayValue: '0' }
                ],
                total: { value: 1200, displayValue: '1,200' }, totalCount: 2
            },
            {
                dimension: 'city_name', metric: 'product_click_count_for_audience',
                rows: [], total: null, totalCount: 0
            }
        ] }]
    };
    const submitted = structuredClone(data);
    submitted.audience[0].reports[0].msToken = 'private-token';
    let active;
    try {
        active = await start(dataDir);
        const saved = await post(active.url, { shop, date: day, kind: 'materials', collectedAt: later, data: submitted });
        assert.deepEqual(await saved.json(), { status: 'ok', saved: true });
        await stop(active.server);

        active = await start(dataDir);
        const detail = await (await fetch(`${active.url}?date=${day}`)).json();
        assert.deepEqual(detail.snapshots[0].data, data);
    } finally {
        if (active?.server.server.listening) await stop(active.server);
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});

test('incremental Qianchuan associations keep other materials and their newest date-range records', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-monitor-qianchuan-associations-'));
    const active = await start(dataDir);
    const product = (id, name) => ({ id, name, dimensions: {}, metrics: {} });
    const association = (id, startDate, label) => ({
        id, startDate, endDate: day, associatedProducts: [product('3840801307485143351', label)]
    });
    const body = (collectedAt, items) => ({ shop, date: day, kind: 'associations', collectedAt, data: { items } });
    try {
        assert.equal((await post(active.url, body(later, [
            association('material-1', '2026-12-01', '最新商品'),
            association('material-1', day, '当天商品')
        ]))).status, 200);
        assert.equal((await post(active.url, body(earlier, [
            association('material-1', '2026-12-01', '旧商品'),
            association('material-2', day, '新材料的商品')
        ]))).status, 200);
        const list = await (await fetch(`${active.url}?date=${day}`)).json();
        const [snapshot] = list.snapshots;
        assert.equal(snapshot.collectedAt, later);
        assert.deepEqual(snapshot.data.items.map(item => item.associatedProducts[0].name), [
            '最新商品', '当天商品', '新材料的商品'
        ]);
        assert.equal((await post(active.url, body(later, [association('material-3', '2026-12-07', '无效日期')]))).status, 400);
    } finally {
        await stop(active.server);
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});

test('association sync keeps a completed result and its actual capture time when newer partial pages arrive', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-monitor-qianchuan-coverage-'));
    const active = await start(dataDir);
    const partial = {
        id: 'material-1', startDate: day, endDate: day,
        associatedProducts: [{ id: '1' }], total: 2, captured: 1, complete: false,
        collectedAt: later
    };
    const full = {
        ...partial, associatedProducts: [{ id: '1' }, { id: '2' }],
        captured: 2, complete: true, collectedAt: earlier
    };
    const body = item => ({ shop, date: day, kind: 'associations', collectedAt: later, data: { items: [item] } });
    try {
        await post(active.url, body(partial));
        await post(active.url, body(full));
        const retry = await post(active.url, body(partial));
        assert.deepEqual(await retry.json(), { status: 'ok', saved: false });
        const index = await (await fetch(active.url)).json();
        assert.equal(index.snapshots[0].collectedAt, earlier);
        const result = await (await fetch(`${active.url}?date=${day}`)).json();
        assert.deepEqual(result.snapshots[0].data.items, [full]);
    } finally {
        await stop(active.server);
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});

test('only the dashboard can clear Qianchuan archives across shops, dates and storage formats', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-monitor-qianchuan-clear-'));
    const snapshots = [
        { shop, date: day, kind: 'materials', collectedAt: later, data: { items: [{ id: 'material' }] } },
        { shop, date: '2026-12-05', kind: 'products', collectedAt: later, data: { products: [{ id: 'product' }] } },
        { shop: '第二个店铺', date: day, kind: 'associations', collectedAt: later, data: { items: [
            { id: 'material', startDate: day, endDate: day, associatedProducts: [{ id: 'product' }] }
        ] } }
    ];
    const fallback = { shop, date: '2026-12-04', kind: 'products', collectedAt: later,
        payload: { data: { products: [{ id: 'legacy-product' }] } } };
    const fallbackDir = path.join(dataDir, 'qianchuan_snapshots', fallback.date);
    const fallbackFile = path.join(fallbackDir, encodeURIComponent(shop) + '__products.json');
    const unrelated = ['stream_events.jsonl', 'settings.json', 'qianchuan_snapshots/2026-12-04/notes.txt'];
    fs.mkdirSync(fallbackDir, { recursive: true });
    fs.writeFileSync(fallbackFile, JSON.stringify(fallback));
    for (const file of unrelated) fs.writeFileSync(path.join(dataDir, file), 'keep');

    let active;
    try {
        active = await start(dataDir);
        const origin = new URL(active.url).origin;
        for (const snapshot of snapshots) assert.equal((await post(active.url, snapshot)).status, 200);
        for (const headers of [
            {}, { Origin: 'https://outside.example' }, { Origin: 'https://qianchuan.jinritemai.com' },
            { Origin: 'chrome-extension://sample-extension' },
            { Origin: origin, 'Sec-Fetch-Site': 'cross-site' }
        ]) {
            const rejected = await fetch(active.url, { method: 'DELETE', headers });
            assert.equal(rejected.status, 403);
            assert.equal(rejected.headers.get('Access-Control-Allow-Origin'), null);
        }
        const archives = await fetch(active.url);
        assert.equal(archives.headers.get('Allow'), 'GET, POST, DELETE');
        assert.ok((await archives.json()).snapshots.length >= snapshots.length);
        assert.ok(fs.existsSync(fallbackFile));

        const clear = () => fetch(active.url, { method: 'DELETE', headers: {
            Origin: new URL(active.url).origin, 'Sec-Fetch-Site': 'same-origin'
        } });
        assert.deepEqual(await (await clear()).json(), { status: 'ok', deleted: snapshots.length + 1 });
        assert.deepEqual(await (await fetch(active.url)).json(), { snapshots: [] });
        assert.equal(fs.existsSync(fallbackFile), false);
        for (const file of unrelated) assert.equal(fs.readFileSync(path.join(dataDir, file), 'utf8'), 'keep');
        await stop(active.server);

        active = await start(dataDir);
        assert.deepEqual(await (await fetch(active.url)).json(), { snapshots: [] });
        assert.deepEqual(await (await clear()).json(), { status: 'ok', deleted: 0 });
        const recollected = await post(active.url, { ...snapshots[0], collectedAt: earlier });
        assert.deepEqual(await recollected.json(), { status: 'ok', saved: true });
    } finally {
        if (active?.server.server.listening) await stop(active.server);
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});

test('clearing Qianchuan rejects an upload already in flight and accepts the next collection', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-monitor-qianchuan-inflight-'));
    const active = await start(dataDir);
    const snapshot = { shop, date: day, kind: 'materials', collectedAt: later, data: { items: [{ id: 'material' }] } };
    const started = new Promise(resolve => active.server.server.once('request', resolve));
    let pending;
    let uploaded;
    try {
        pending = http.request(active.url, { method: 'POST', headers: {
            'Content-Type': 'application/json', Origin: 'https://qianchuan.jinritemai.com'
        } });
        uploaded = new Promise((resolve, reject) => {
            pending.once('response', (res) => {
                res.resume();
                resolve(res.statusCode);
            });
            pending.once('error', reject);
        });
        const body = JSON.stringify(snapshot);
        pending.write(body.slice(0, 1));
        await started;
        const cleared = await fetch(active.url, {
            method: 'DELETE', headers: { Origin: new URL(active.url).origin }
        });
        assert.deepEqual(await cleared.json(), { status: 'ok', deleted: 0 });
        pending.end(body.slice(1));
        assert.equal(await uploaded, 409);
        assert.deepEqual(await (await fetch(active.url)).json(), { snapshots: [] });
        assert.deepEqual(await (await post(active.url, snapshot)).json(), { status: 'ok', saved: true });
    } finally {
        pending?.destroy();
        await uploaded?.catch(() => {});
        await stop(active.server);
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});
