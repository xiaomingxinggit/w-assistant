const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');
const { LiveMonitor } = require('../src/collector/live-monitor');

const compass = 'https://compass.jinritemai.com';
const roomId = '7123456789012345678';
const dashboard = compass + '/screen/live/shop?live_room_id=' + roomId;
const overview = '<div id="compass-shop-header"><span class="userName-fixture">本店</span></div>' +
    '<section class="livingContainer-fixture">正在直播<div class="card-fixture">' +
    '<span class="nickname-fixture">本店</span>直播中<a href="' + dashboard + '">大屏</a></div></section>';
const targetShop = 'chikoku官方旗舰店';
const otherShop = 'chikoku女鞋旗舰店';
const switchableOverview = `
    <div id="compass-shop-header">
        <div class="ecom-dropdown-trigger" onclick="document.querySelector('.dropDownWrapper-test').hidden=false">
            <div class="userName-test">${otherShop}</div>
        </div>
    </div>
    <section class="livingContainer-test">正在直播
        <div class="card-test"><span class="nickname-test">${otherShop}</span>直播中
            <a href="/screen/live/shop?live_room_id=11">大屏</a>
        </div>
    </section>
    <div class="dropDownWrapper-test" hidden>
        <div class="switchAccount-test" onclick="document.querySelector('[role=dialog]').hidden=false">切换数据视角</div>
    </div>
    <div role="dialog" hidden>请选择店铺
        <div class="index_roleItem__test"><div class="index_introName__test">${otherShop}</div>正常营业</div>
        <div class="index_roleItem__test" onclick="selectShop()"><div class="index_introName__test">${targetShop}</div>正常营业</div>
    </div>
    <script>
        function selectShop() {
            document.querySelector('[role=dialog]').hidden = true;
            document.querySelector('.userName-test').textContent = '${targetShop}';
            document.querySelector('.nickname-test').textContent = '${targetShop}';
            document.querySelector('.card-test a').href = '${dashboard}';
        }
    </script>`;

function compassResponse(route, initialPage) {
    const url = new URL(route.request().url());
    if (url.origin !== compass) return route.abort();
    if (route.request().resourceType() === 'document') {
        const body = url.pathname === '/shop/live-overview' ? initialPage : '<main>直播大屏</main>';
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html>' + body });
    }
    const round = Number(url.searchParams.get('round'));
    const fields = values => Object.entries(values).map(([index_name, value]) => ({ index_name, value: { value } }));
    if (url.pathname.endsWith('/core_data')) {
        const core_data = fields({
            gpm: 120000, watch_pay_ucnt_ratio: 0.06, avg_watch_duration: 52, stat_cost: 1300 * round,
            old_fans_pay_ucnt_ratio: 0.12, interact_watch_ucnt_ratio: 0.08,
            follow_anchor_watch_ucnt_ratio: 0.01, real_refund_amt_ratio: 0.04
        });
        return route.fulfill({ json: { data: { core_data, pay_amt: { value: 68000 * round } } } });
    }
    if (url.pathname.endsWith('/product_list')) {
        const index_data = fields({
            pay_amt: 34000 * round, product_show_ucnt: 500, product_click_ucnt: 49,
            product_show_click_ucnt_ratio: 0.098, product_click_pay_ucnt_ratio: 0.05, gpm: 68000
        });
        return route.fulfill({ json: { data: {
            index_selected: index_data.map(item => item.index_name), sort_field: 'pay_amt', is_asc: false,
            data_result: [{ product_id: '33', title: '测试商品', index_data }]
        } } });
    }
    return route.abort();
}

async function openLiveTabs(t, { assignedShop = '', duplicate = false } = {}) {
    const browser = await chromium.launch({
        channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking']
    });
    const context = await browser.newContext({ serviceWorkers: 'block' });
    context.setDefaultTimeout(10000);
    await context.route('**/*', route => compassResponse(route, assignedShop ? switchableOverview : overview));
    const live = await context.newPage();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-tabs-'));
    const server = new CollectorServer({
        port: 0, dataDir: dir, settingsDir: dir,
        browserCollection: { openLiveBrowser: (_, __, token) => live.goto(compass + '/shop/live-overview#w-assistant-live=' + token) }
    });
    t.after(async () => {
        await browser.close();
        await new Promise(resolve => server.stop(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, data) => err ? reject(err) : resolve(data)));
    const local = 'http://127.0.0.1:' + port;
    const script = await fetch(local + '/douyin_sentinel.user.js');
    assert.equal(script.status, 200);
    const events = [];
    const streams = new Map();
    const discoveries = [];
    await context.exposeBinding('postLocal', async ({ page }, url, headers, body) => {
        assert.equal(new URL(url).origin, local);
        const res = await fetch(url, { method: 'POST', headers, body, redirect: 'error' });
        const payload = JSON.parse(body);
        if (url.endsWith('/api/sentinel/live-monitor') && payload.roomId) discoveries.push([payload.roomId, payload.shop]);
        if (payload.events) {
            streams.set(page, payload.stream);
            for (const event of payload.events) events.push([page === live ? '直播' : '商品', event.eventType]);
        }
        return { status: res.status, responseText: await res.text() };
    });
    const source = await script.text();
    await context.addInitScript({ content: `
        window.GM_getValue = (key, fallback) => key === 'backend_url' ? '${local}' : fallback;
        window.GM_openInTab = url => window.open(url, '_blank', 'noopener');
        window.GM_xmlhttpRequest = req => postLocal(req.url, req.headers, req.data).then(req.onload, req.onerror);
        function inject() {
            ${source}
        }
        inject();
        if (${duplicate} && location.pathname === '/screen/live/shop') inject();
    ` });

    const control = body => fetch(local + '/api/control/live-monitor', {
        method: 'POST', headers: { Origin: local, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    if (assignedShop) {
        const config = {
            autoStart: false, products: true, rooms: { chrome: '', edge: '', firefox: '' },
            shops: { chrome: assignedShop, edge: '', firefox: '' }
        };
        const saved = await control({ action: 'save', config });
        assert.equal(saved.status, 200);
        const restored = new LiveMonitor(dir);
        await restored.restore();
        assert.deepEqual(restored.view().config.shops, config.shops);
    }
    const nextPage = context.waitForEvent('page');
    const start = await control({ action: 'start', browser: 'chrome' });
    assert.equal(start.status, 200);
    const products = await nextPage;
    assert.deepEqual(discoveries, [[roomId, assignedShop || undefined]]);
    await Promise.all([live.waitForURL(dashboard + '#data'), products.waitForURL(dashboard + '#product')]);
    return { live, products, local, server, context, events, streams, control };
}

async function capture(page, round) {
    await page.evaluate(async ({ roomId, round }) => {
        const api = '/compass_api/shop/live/live_screen/';
        await Promise.all(['core_data', 'product_list'].map(name =>
            fetch(api + name + '?room_id=' + roomId + '&round=' + round).then(res => res.json())));
    }, { roomId, round });
}

async function verifyLiveTabs(t, options) {
    const fixture = await openLiveTabs(t, options);
    const { live, products, local, server, context, events } = fixture;
    for (const round of [1, 2]) {
        await Promise.all([live, products].map(page => capture(page, round)));
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline &&
            (events.length < round * 2 || server.liveMonitor.view().sessions.chrome.state !== 'ready')) await delay(30);
        const session = server.liveMonitor.view().sessions.chrome;
        assert.equal(session.state, 'ready', session.message);
        assert.equal(session.roomId, roomId);
        const { rooms } = await (await fetch(local + '/api/rooms')).json();
        assert.deepEqual(rooms.map(room => room.roomId), [roomId]);
        assert.equal(rooms[0].latestMetrics.gmv_amount_yuan, 680 * round);
        assert.equal(rooms[0].latestMetrics.ad_cost_yuan, 13 * round);
        assert.equal(rooms[0].metricHistory.length, round);
        assert.equal(rooms[0].productList.products[0].product_pay_amount_yuan, 340 * round);
        assert.equal(rooms[0].productList.collection.reportSequence, round);
        assert.equal(rooms[0].productList.collection.intervalMinutes, 0);
    }
    assert.equal(context.pages().length, 2);
    assert.deepEqual(events.filter(([tab]) => tab === '直播').map(([, type]) => type), ['CORE_METRICS', 'CORE_METRICS']);
    assert.deepEqual(events.filter(([tab]) => tab === '商品').map(([, type]) => type), ['PRODUCT_LIST', 'PRODUCT_LIST']);
    assert.deepEqual(server.scriptCommands.snapshot().commands.map(c => [c.action, c.status]).sort(), [
        ['compass.metrics.start', 'succeeded'], ['compass.products.start', 'succeeded']
    ]);
    return fixture;
}

test('总控从直播概览启动双页，分别确认预设，只将每轮直播和商品数据各回传一次', t => verifyLiveTabs(t));
test('总控保存指定店铺后，先切换店铺再绑定唯一目标房间，双页只回传该场数据', t =>
    verifyLiveTabs(t, { assignedShop: targetShop }));

test('重复注入只启用一个面板，变更目标后旧商品页关闭、无法关闭的直播页停报', async t => {
    const { live, products, server, control, events } = await verifyLiveTabs(t, { duplicate: true });
    for (const page of [live, products]) assert.equal(await page.locator('#douyin-sentinel-hud').count(), 1);
    assert.equal(server.scriptCommands.snapshot().clients.length, 2);
    await live.evaluate(() => { window.close = () => { window.closeAttempted = true; }; });
    const config = server.liveMonitor.view().config;
    const [saved] = await Promise.all([
        control({ action: 'save', config: { ...config, shops: { ...config.shops, chrome: targetShop } } }),
        live.waitForFunction(() => window.closeAttempted), products.waitForEvent('close')
    ]);
    assert.equal(saved.status, 200);
    await capture(live, 3);
    await delay(2100); // 等待一个完整的指令轮询周期。
    assert.equal(events.length, 4);
    assert.equal(server.scriptCommands.snapshot().clients.length, 0);
});

test('旧脚本、错误角色和刷新前的直播页都不能覆盖当前指标', async t => {
    const { live, products, streams, server, local, events, context } = await verifyLiveTabs(t);
    async function rejectMetric(eventId, stream) {
        const res = await fetch(local + '/api/stream/events', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stream, events: [{
                eventId, roomId, timestampIso: new Date().toISOString(), eventType: 'CORE_METRICS', gmv_amount_yuan: 1
            }] })
        });
        const reply = await res.json();
        assert.equal(reply.applied, 0);
        assert.equal(reply.streamAccepted, false);
    }
    await rejectMetric('unbound');
    await rejectMetric('wrong-role', streams.get(products));
    const previous = streams.get(live);
    await live.reload();
    await capture(live, 3);
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && (events.length < 5 ||
        server.liveMonitor.view().sessions.chrome.state !== 'ready')) await delay(30);
    assert.equal(context.pages().length, 2);
    assert.equal(server.liveMonitor.view().sessions.chrome.state, 'ready');
    assert.notEqual(streams.get(live).clientId, previous.clientId);
    await rejectMetric('late-delivery', previous);
    const { rooms } = await (await fetch(local + '/api/rooms')).json();
    assert.equal(rooms[0].metricHistory.length, 3);
    assert.equal(rooms[0].latestMetrics.gmv_amount_yuan, 2040);
    assert.equal(rooms[0].productList.collection.reportSequence, 2);
});
