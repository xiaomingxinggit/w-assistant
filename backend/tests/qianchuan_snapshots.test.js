const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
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
