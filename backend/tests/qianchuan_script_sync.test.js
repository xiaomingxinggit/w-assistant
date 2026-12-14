const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { CollectorServer } = require('../src/collector/server');

test('油猴上传沿用原回执，只向本机总控合并通知已写入的千川归档', async t => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianchuan-script-'));
    const server = new CollectorServer({ port: 0, dataDir, settingsDir: dataDir });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    const origin = 'http://127.0.0.1:' + port;
    clearInterval(server.broadcastInterval);
    t.after(async () => {
        if (server.server.listening) await new Promise(resolve => server.stop(resolve));
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    const subscribe = source => fetch(origin + '/api/stream/subscribe', { headers: { Origin: source } });
    const dashboard = await subscribe(origin);
    const external = await subscribe('https://outside.example');
    const date = '2026-12-10';
    const collectedAt = '2026-12-10T08:00:00Z';
    const post = async (route, payload) => {
        const response = await fetch(origin + '/api/qianchuan/' + route, {
            method: 'POST',
            headers: { Origin: 'https://qianchuan.jinritemai.com', 'Content-Type': 'application/json' },
            body: JSON.stringify({ shop: '测试店', date, collectedAt, ...payload })
        });
        assert.equal(response.status, 200);
        return response.json();
    };
    const materials = { kind: 'materials', data: { items: [{ id: '123', name: '测试素材' }] } };
    const plans = { kind: 'products', data: { products: [], planRows: [] } };
    const links = { kind: 'associations', data: { items: [
        { id: '123', startDate: date, endDate: date, associatedProducts: [] }
    ] } };
    for (const payload of [materials, links, plans]) {
        assert.deepEqual(await post('snapshots', payload), { status: 'ok', saved: true });
    }
    const live = { data: { startDate: date, endDate: date, rows: [] } };
    assert.deepEqual(await post('live-performance', live), {
        status: 'ok', saved: true, outcome: 'accepted', collectedAt: '2026-12-10T08:00:00.000Z'
    });
    server.broadcastSnapshot();
    assert.equal((await post('live-performance', live)).outcome, 'up-to-date');
    assert.equal((await post('snapshots', { ...materials, collectedAt: '2026-12-10T07:00:00Z' })).saved, false);
    server.broadcastSnapshot();
    await new Promise(resolve => server.stop(resolve));

    const stream = await dashboard.text();
    const notifications = [...stream.matchAll(/event: qianchuan:archive\ndata: (.+)\n\n/g)].map(match => JSON.parse(match[1]));
    assert.deepEqual(notifications, [{ type: 'products', date }, { type: 'performance' }]);
    assert.doesNotMatch(await external.text(), /qianchuan:archive|测试店|测试素材/);
});
