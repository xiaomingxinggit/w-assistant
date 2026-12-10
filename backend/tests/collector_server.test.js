const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('http');
const os = require('node:os');
const path = require('node:path');
const { version: appVersion } = require('../package.json');
const { CollectorServer } = require('../src/collector/server');

function makeRequest(options, body) {
    return new Promise((resolve, reject) => {
        const req = http.request(options, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
        });
        req.on('error', reject);
        if (body) {
            req.write(typeof body === 'string' ? body : JSON.stringify(body));
        }
        req.end();
    });
}

test('CollectorServer serves the dashboard version, receives events and heartbeats, and exports CSV', async (t) => {
    const testPort = 28999;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-monitor-server-'));
    const server = new CollectorServer({
        port: testPort,
        host: '127.0.0.1',
        dataDir
    });

    await new Promise((resolve, reject) => {
        server.start((err) => err ? reject(err) : resolve());
    });

    t.after(() => {
        return new Promise(resolve => server.stop(() => {
            fs.rmSync(dataDir, { recursive: true, force: true });
            resolve();
        }));
    });

    const dashboardRes = await makeRequest({ hostname: '127.0.0.1', port: testPort, path: '/' });
    assert.equal(dashboardRes.status, 200);
    assert.match(dashboardRes.headers['content-type'], /^text\/html/);
    const versionLabel = dashboardRes.body.match(/<span class="app-version"[^>]*>([^<]+)<\/span>/);
    assert.equal(versionLabel?.[1], `v${appVersion}`);

    // 1. 测试发送心跳 (注册一个房间)
    const hbRes = await makeRequest({
        hostname: '127.0.0.1',
        port: testPort,
        path: '/api/sentinel/heartbeat',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    }, {
        roomId: 'test_room_101',
        shopName: '旗舰店 A',
        sentinelVersion: '1.1.0'
    });

    assert.equal(hbRes.status, 200);
    const hbJson = JSON.parse(hbRes.body);
    assert.equal(hbJson.status, 'ok');
    assert.equal(hbJson.activeRoomsCount, 1);
    assert.equal(hbJson.refreshRequestId, '');

    const postEvents = (...events) => makeRequest({
        hostname: '127.0.0.1', port: testPort, method: 'POST', path: '/api/stream/events'
    }, { events });
    const getRooms = async () => JSON.parse((await makeRequest({ port: testPort, path: '/api/rooms' })).body).rooms;
    const getRefreshStatus = async () => JSON.parse((await makeRequest({ port: testPort, path: '/api/control/refresh' })).body);
    const metric = {
        eventId: 'metric_before_refresh', roomId: 'test_room_101', eventType: 'CORE_METRICS',
        timestampIso: new Date().toISOString(), gmv_amount_yuan: 100
    };
    assert.deepEqual(await getRooms(), [], 'heartbeat alone does not create a row');
    assert.equal(JSON.parse((await postEvents(metric)).body).applied, 1);
    assert.equal((await getRooms())[0].latestMetrics.gmv_amount_yuan, 100);
    const liveCacheFiles = ['room_snapshots.json', 'stream_events.jsonl'].map(name => path.join(dataDir, name));
    for (const file of liveCacheFiles) fs.writeFileSync(file, '{}');
    const qianchuanFile = path.join(dataDir, 'qianchuan_snapshots.db');
    fs.writeFileSync(qianchuanFile, 'archive fixture');

    // 总控发出立即刷新请求，下一次心跳把请求下发给当前在线直播间。
    const refreshRes = await makeRequest({
        hostname: '127.0.0.1',
        port: testPort,
        path: '/api/control/refresh',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    }, {});
    assert.equal(refreshRes.status, 202);
    const refreshJson = JSON.parse(refreshRes.body);
    assert.equal(refreshJson.status, 'pending');
    assert.equal(refreshJson.requestedRoomCount, 1);
    assert.equal(refreshJson.acknowledgedRoomCount, 0);
    assert.equal(typeof refreshJson.refreshRequestId, 'string');
    assert.ok(refreshJson.refreshRequestId.length >= 8);
    assert.deepEqual(await getRooms(), []);
    assert.ok(liveCacheFiles.every(file => !fs.existsSync(file)));
    assert.equal(fs.readFileSync(qianchuanFile, 'utf8'), 'archive fixture');

    const requestHbRes = await makeRequest({
        hostname: '127.0.0.1',
        port: testPort,
        path: '/api/sentinel/heartbeat',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    }, { roomId: 'test_room_101', shopName: '旗舰店 A' });
    assert.equal(JSON.parse(requestHbRes.body).refreshRequestId, refreshJson.refreshRequestId);

    const ackHbRes = await makeRequest({
        hostname: '127.0.0.1',
        port: testPort,
        path: '/api/sentinel/heartbeat',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    }, {
        roomId: 'test_room_101',
        shopName: '旗舰店 A',
        refreshRequestAckId: refreshJson.refreshRequestId
    });
    assert.equal(ackHbRes.status, 200);
    assert.equal((await getRefreshStatus()).status, 'pending', 'legacy acknowledgements are insufficient');
    assert.deepEqual(await getRooms(), []);
    const refreshTime = refreshJson.requestedAtIso;
    const obsoleteEvents = [
        metric,
        { ...metric, timestampIso: refreshTime, sourceChannel: 'control_refresh' },
        { ...metric, timestampIso: refreshTime, sourceChannel: 'reconnect' },
        { eventType: 'PRODUCT_LIST', roomId: metric.roomId, timestampIso: refreshTime,
            productDataObservedAtIso: metric.timestampIso, products: [{ productName: '旧商品' }] }
    ];
    assert.equal(JSON.parse((await postEvents(...obsoleteEvents)).body).applied, 0);
    assert.deepEqual(await getRooms(), []);
    assert.equal((await getRefreshStatus()).status, 'pending');

    // 2. 测试发送业务核心事件
    const evRes = await makeRequest({
        hostname: '127.0.0.1',
        port: testPort,
        path: '/api/stream/events',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    }, {
        events: [
            {
                eventId: 'test_evt_1',
                timestampIso: refreshTime,
                roomId: 'test_room_101',
                eventType: 'CORE_METRICS',
                gmv_amount_yuan: 8888.88,
                online_viewers_count: 66,
                pay_combo_orders_count: 99
            }
        ]
    });

    assert.equal(evRes.status, 200);
    const evJson = JSON.parse(evRes.body);
    assert.equal(evJson.received, 1);
    assert.equal(evJson.applied, 1);
    assert.equal((await getRefreshStatus()).status, 'complete');

    // 商品事件给总控前端保留可展示的商品名称，商品 ID 仅作为内部标识。
    const productName = 'chikoku雪球猫爪棉靴 热销款';
    const productRes = await makeRequest({
        hostname: '127.0.0.1',
        port: testPort,
        path: '/api/stream/events',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    }, {
        events: [{
            eventId: 'test_product_evt_1',
            timestampIso: new Date().toISOString(),
            roomId: 'test_room_101',
            eventType: 'PRODUCT_LIST',
            products: [{
                productId: '3783122488695848970',
                productName,
                cartIndex: 1
            }]
        }]
    });

    assert.equal(productRes.status, 200);
    assert.equal(JSON.parse(productRes.body).applied, 1);
    assert.ok(liveCacheFiles.every(file => !fs.existsSync(file)));

    // 3. 测试获取全大盘快照 GET /api/rooms
    const roomsRes = await makeRequest({
        hostname: '127.0.0.1',
        port: testPort,
        path: '/api/rooms',
        method: 'GET'
    });

    assert.equal(roomsRes.status, 200);
    const roomsJson = JSON.parse(roomsRes.body);
    assert.equal(roomsJson.summary.total_rooms_count, 1);
    assert.equal(roomsJson.summary.total_gmv_amount_yuan, 8888.88);
    assert.equal(roomsJson.summary.total_online_viewers_count, 66);
    const frontendProduct = roomsJson.rooms[0].productList.products[0];
    assert.equal(frontendProduct.productName, productName);
    assert.equal(Object.hasOwn(frontendProduct, 'productId'), false);

    // 4. 测试导出 CSV GET /api/export/csv
    const csvRes = await makeRequest({
        hostname: '127.0.0.1',
        port: testPort,
        path: '/api/export/csv',
        method: 'GET'
    });

    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.headers['content-type'].includes('text/csv'));
    assert.ok(csvRes.body.includes('test_room_101'));
    assert.ok(csvRes.body.includes('8888.88'));
});

test('performance workspace serves selected local assets and explains a missing checkout', async (t) => {
    const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'performance-workspace-'));
    const chromeExTestDir = path.join(fixtureDir, 'ChromeExTest');
    const server = new CollectorServer({ port: 0, dataDir: path.join(fixtureDir, 'data'), chromeExTestDir });
    const { port } = await new Promise((resolve, reject) => {
        server.start((err, info) => err ? reject(err) : resolve(info));
    });
    t.after(() => new Promise(resolve => server.stop(() => {
        fs.rmSync(fixtureDir, { recursive: true, force: true });
        resolve();
    })));

    const request = (pathname, options) => makeRequest({ hostname: '127.0.0.1', port, path: pathname, ...options });
    const appPath = '/performance/options/options.html';
    const missing = await request(appPath);
    assert.equal(missing.status, 503);
    assert.match(missing.body, /业绩汇总暂不可用/);

    fs.mkdirSync(path.join(chromeExTestDir, 'options'), { recursive: true });
    fs.writeFileSync(path.join(chromeExTestDir, 'options/options.html'),
        '<html><head></head><body>千川自动化<script src="options.js"></script></body></html>');
    fs.writeFileSync(path.join(chromeExTestDir, 'options/console.js'),
        'const statusCopy = "暂存 \u00b7 未生成";');
    fs.writeFileSync(path.join(chromeExTestDir, 'manifest.json'), '{}');

    const page = await request(appPath);
    assert.equal(page.status, 200);
    assert.match(page.body, /业绩计算/);
    assert.match(page.body, /src="\/performance\/embed\.js"/);
    assert.doesNotMatch(page.body, /src="options\.js"/);
    assert.match(page.headers['content-security-policy'], /frame-ancestors 'self'; sandbox allow-scripts allow-downloads/);
    assert.match(page.headers['content-security-policy'], /style-src [^;]+\/theme\.css/);
    assert.match(page.body, /href="\/theme\.css"/);
    assert.match((await request('/')).body, /href="\/theme\.css"/);
    assert.match((await request('/theme.css')).body, /--glass-card-bg:/);
    assert.match((await request('/performance/performance.css')).body, /var\(--glass-card-bg\)/);
    const script = await request('/performance/options/console.js');
    assert.match(script.headers['content-type'], /javascript/);
    assert.match(script.body, /暂存 未生成/);
    assert.equal((await request('/performance/manifest.json')).status, 404);
    assert.equal((await request(appPath, { headers: { Host: 'external.example' } })).status, 403);
});
