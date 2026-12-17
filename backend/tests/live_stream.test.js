const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CollectorServer } = require('../src/collector/server');

async function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-stream-'));
    const started = [];
    const server = new CollectorServer({ port: 0, settingsDir: dir, dataDir: dir, browserCollection: {
        openLiveBrowser: async (browser, roomId, token) => started.push({ browser, roomId, token })
    } });
    t.after(async () => {
        await new Promise(resolve => server.stop(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    });
    fs.writeFileSync(path.join(dir, 'live-monitor.json'), JSON.stringify({
        rooms: { chrome: '110', edge: '220', firefox: '330' }, products: true, autoStart: false
    }));
    const { port } = await new Promise((resolve, reject) => server.start((err, data) => err ? reject(err) : resolve(data)));
    const local = 'http://127.0.0.1:' + port;
    const post = async (pathname, body) => {
        const result = await fetch(local + pathname, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-W-Assistant-Client': '1' },
            body: JSON.stringify(body)
        });
        assert.equal(result.status, 200);
        return result.json();
    };
    const connect = async ({ roomId, token }, role, previousClientId) => {
        const stream = { clientId: randomUUID(), clientKey: randomUUID() };
        const result = await post('/api/sentinel/commands/poll', {
            ...stream, label: '测试店铺', kind: 'compass', actions: ['compass.' + role + '.start'],
            launch: { token, roomId, role, previousClientId, ready: true, protocol: 2 }
        });
        assert.equal(result.streamAccepted, true);
        return stream;
    };
    const events = (stream, ...events) => post('/api/stream/events', { stream, events });
    const beat = (stream, roomId) => post('/api/sentinel/heartbeat', { roomId, stream, shopName: '旧页' });
    const metric = (roomId, value = 100) => ({ roomId, eventId: randomUUID(), eventType: 'CORE_METRICS',
        timestampIso: new Date().toISOString(), shopName: '测试店铺', gmv_amount_yuan: value });
    return { server, started, post, connect, events, beat, metric };
}

test('配置过的总控重启后，旧版本页面不能通过匿名事件或心跳恢复监控', async t => {
    const { server, events, post, beat, metric } = await fixture(t);
    assert.equal((await events(undefined, metric('110'))).applied, 0);
    assert.equal((await post('/api/stream/events', metric('110'))).streamAccepted, false);
    assert.equal((await beat(undefined, '110')).streamAccepted, false);
    assert.equal(server.calculator.rooms.size, 0);
    assert.equal(server.sentinelLastSeen.size, 0);
});

test('三浏览器重复启动只保留六个上报端，换绑后旧数据、心跳、错页及跨房间批次均无效', async t => {
    const { server, started, connect, events, beat, metric } = await fixture(t);
    await server.liveMonitor.start();
    await server.liveMonitor.start();
    assert.equal(started.length, 3);
    for (const run of started) {
        const { roomId } = run;
        const old = await connect(run, 'metrics');
        const goods = await connect(run, 'products');
        const current = await connect(run, 'metrics', old.clientId);
        const list = { ...metric(roomId), eventType: 'PRODUCT_LIST', products: [{ productId: '1' }] };
        assert.equal((await events(current, metric(roomId))).applied, 1);
        assert.equal((await events(goods, list)).applied, 1);
        assert.equal((await beat(old, roomId)).streamAccepted, false);
        assert.equal((await events(old, metric(roomId, 900))).streamAccepted, false);
        assert.equal((await events({ ...current, clientKey: randomUUID() }, metric(roomId, 800))).applied, 0);
        assert.equal((await events(goods, metric(roomId, 700))).applied, 0);
        assert.equal((await events(current, { ...list, eventId: randomUUID(), products: [] })).applied, 0);
        assert.equal((await events(current, metric('999', 600))).applied, 0);
        assert.equal((await events(current, metric(roomId, 500), metric('999'))).applied, 0);
        const room = server.calculator.rooms.get(roomId);
        assert.equal(room.shopName, '测试店铺');
        assert.equal(room.metricHistory.length, 1);
        assert.equal(room.latestMetrics.gmv_amount_yuan, 100);
        assert.equal(room.productList.products.length, 1);
        assert.ok(!JSON.stringify(server.calculator.getDashboardSnapshot()).includes(current.clientKey));
    }
    assert.equal(server.scriptCommands.snapshot().clients.length, 6);
    assert.equal(server.calculator.rooms.size, 3);
});
