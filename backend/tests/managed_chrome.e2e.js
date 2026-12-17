const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');

const shops = ['chikoku官方旗舰店', 'chikoku鞋类旗舰店', 'chikoku女鞋旗舰店'];
const compass = 'https://compass.jinritemai.com';
const offline = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking'];
const roomOf = shop => '712345678901234567' + shops.indexOf(shop);
const fields = values => Object.entries(values).map(([index_name, value]) => ({ index_name, value: { value } }));

function fixture(route, shop) {
    const url = new URL(route.request().url());
    const html = body => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html>' + body });
    if (url.origin === 'https://fxg.jinritemai.com' && url.pathname.startsWith('/ffa/')) {
        return html('<button>巨量千川</button>');
    }
    if (url.origin !== compass) return route.abort();
    const room = roomOf(shop);
    if (url.pathname === '/shop/live-overview') return html(`
        <div id="compass-shop-header"><span class="userName-test">${shop}</span></div>
        <section class="livingContainer-test">正在直播<div class="card-test">
            <span class="nickname-test">${shop}</span>直播中
            <a href="/screen/live/shop?live_room_id=${room}">大屏</a></div></section>`);
    if (url.pathname === '/screen/live/shop') return html(`
        <main>大屏</main>
        <script>
            window.sample = round => Promise.all(['core_data', 'product_list'].map(name =>
                fetch('/compass_api/shop/live/live_screen/' + name + '?room_id=${room}&round=' + round)
                    .then(response => response.json())));
            sample(1);
        </script>`);
    if (url.searchParams.get('room_id') !== room) return route.abort();
    const n = Number(url.searchParams.get('round')) * (shops.indexOf(shop) + 1);
    if (url.pathname.endsWith('/core_data')) {
        return route.fulfill({ json: { data: { pay_amt: { value: n * 5400 }, core_data: fields({
            gpm: 120000, watch_pay_ucnt_ratio: 0.06, avg_watch_duration: 52, stat_cost: 1300,
            old_fans_pay_ucnt_ratio: 0.12, interact_watch_ucnt_ratio: 0.08,
            follow_anchor_watch_ucnt_ratio: 0.01, real_refund_amt_ratio: 0.04
        }) } } });
    }
    if (url.pathname.endsWith('/product_list')) {
        const index_data = fields({ pay_amt: n * 1200, product_show_ucnt: 500, product_click_ucnt: 49,
            product_show_click_ucnt_ratio: 0.098, product_click_pay_ucnt_ratio: 0.05, gpm: 68000 });
        return route.fulfill({ json: { data: { sort_field: 'pay_amt', is_asc: false,
            index_selected: index_data.map(item => item.index_name),
            data_result: [{ product_id: '33', title: '测试商品', index_data }] } } });
    }
    return route.abort();
}

test('隔离 Chrome 三店初始化、六页实时采集、重复启动和重开后各自保留资料', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-chrome-'));
    const launches = [];
    const liveChrome = {
        async launchPersistentContext(profile, options) {
            const shop = path.basename(profile);
            assert.ok(shops.includes(shop));
            assert.equal(path.dirname(path.dirname(profile)), dir);
            assert.equal(options.channel, 'chrome');
            const context = await chromium.launchPersistentContext(profile, {
                ...options, headless: true, args: [...options.args, ...offline], serviceWorkers: 'block'
            });
            launches.push({ context, shop, profile });
            await context.route('**/*', route => fixture(route, shop));
            return context;
        }
    };
    const server = new CollectorServer({ port: 0, dataDir: dir, settingsDir: dir, browserCollection: { liveChrome } });
    let browser;
    t.after(async () => {
        await browser?.close();
        await new Promise(resolve => server.stop(resolve));
        await Promise.all(launches.map(({ context }) => context.close()));
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    const local = 'http://127.0.0.1:' + port;
    const endpoint = local + '/api/control/live-monitor';
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: offline });
    const dashboard = await browser.newPage({ serviceWorkers: 'block' });
    dashboard.setDefaultTimeout(12000);
    await dashboard.route('**/*', route => new URL(route.request().url()).origin === local ? route.continue() : route.abort());
    await dashboard.goto(local);
    const click = async label => {
        const [response] = await Promise.all([
            dashboard.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST'),
            dashboard.locator('#liveLauncher').getByRole('button', { name: label, exact: true }).click()
        ]);
        assert.equal(response.status(), 200);
    };
    const until = async state => {
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
            const sessions = Object.values(server.liveMonitor.view().sessions);
            if (sessions.every(s => s.state === state)) return;
            if (sessions.some(s => s.state === 'error')) break;
            await delay(60);
        }
        assert.fail('未到达 ' + state + ' ' + JSON.stringify(server.liveMonitor.view().sessions));
    };
    const verifyRound = async round => {
        const deadline = Date.now() + 5000;
        let rooms;
        do {
            rooms = (await (await fetch(local + '/api/rooms')).json()).rooms;
            if (rooms.length === 3 && rooms.every(r => r.metricHistory.length >= round &&
                r.productList.collection.reportSequence >= round)) break;
            await delay(40);
        } while (Date.now() < deadline);
        assert.equal(rooms.length, 3);
        for (const [index, shop] of shops.entries()) {
            const room = rooms.find(r => r.roomId === roomOf(shop));
            assert.equal(room.shopName, shop);
            assert.equal(room.metricHistory.length, round);
            assert.equal(room.productList.collection.reportSequence, round);
            assert.equal(room.latestMetrics.gmv_amount_yuan, 54 * round * (index + 1));
            assert.equal(room.productList.products[0].product_pay_amount_yuan, 12 * round * (index + 1));
        }
    };
    const checkTabs = async () => {
        for (const { context, shop } of launches.slice(-3)) {
            const pages = context.pages();
            assert.deepEqual(pages.map(p => new URL(p.url()).hash).sort(), ['#data', '#product']);
            for (const page of pages) {
                assert.equal(new URL(page.url()).searchParams.get('live_room_id'), roomOf(shop));
                assert.equal(await page.evaluate(() => localStorage.getItem('fixture-shop')), shop);
            }
        }
    };
    await click('初始化三店');
    await until('initialized');
    assert.equal(launches.length, 3);
    assert.equal(new Set(launches.map(l => l.profile)).size, 3);
    for (const { context, shop } of launches) {
        assert.equal(context.pages().length, 1);
        await context.pages()[0].evaluate(value => localStorage.setItem('fixture-shop', value), shop);
    }
    await click('一键启动');
    await until('ready');
    const repeat = await fetch(endpoint, {
        method: 'POST', headers: { Origin: local, 'Content-Type': 'application/json' }, body: '{"action":"start"}'
    });
    assert.equal(repeat.status, 200);
    assert.equal(launches.length, 3);
    await checkTabs();
    await verifyRound(1);
    await Promise.all(launches.flatMap(({ context }) => context.pages().map(p => p.evaluate(() => window.sample(2)))));
    await verifyRound(2);
    await click('全部关闭');
    await until('idle');
    assert.ok(launches.every(l => !l.context.pages().length));
    assert.equal(server.calculator.rooms.size, 0);
    await click('一键启动');
    await until('ready');
    assert.equal(launches.length, 6);
    assert.equal(new Set(launches.map(l => l.profile)).size, 3);
    await checkTabs();
    await verifyRound(1);
    await click('全部关闭');
    await until('idle');
    assert.ok(launches.every(l => !l.context.pages().length));
    assert.equal(server.calculator.rooms.size, 0);
});
