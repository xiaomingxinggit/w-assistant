const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { selectShop, discoverRoom, configurePage } = require('../src/collector/live-compass');

const origin = 'https://compass.jinritemai.com';
const overview = origin + '/shop/live-overview';
const roomId = '7123456789012345678';
const screen = origin + '/screen/live/shop?live_room_id=' + roomId;
const shop = 'chikoku女鞋旗舰店';
const heading = name => '<div id="compass-shop-header"><div class="ecom-dropdown-trigger"><span class="userName-a">' +
    name + '</span></div></div>';
const card = (name, button) => '<div class="card-a">直播中<span class="nickname-b">' + name + '</span>' + button + '</div>';
const active = cards => '<section class="livingContainer-c">正在直播' + cards + '</section>';
const last = '<div class="lastRoomContainer-a">近一场直播</div>';
const ownLink = card(shop, '<a href="' + screen + '">大屏</a>');
const selection = status => '<div class="index_roleItem__a"><span class="index_introName__a">' + shop + '</span>' + status + '</div>';
let browser;

before(async () => {
    browser = await chromium.launch({
        channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking']
    });
});
after(() => browser?.close());

async function fixture(t, content, url = overview) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    t.after(() => context.close());
    await context.route('**/*', route => {
        const path = new URL(route.request().url());
        if (path.origin !== origin || route.request().resourceType() !== 'document') return route.abort();
        const html = typeof content === 'function' ? content(path) : content;
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html>' + html });
    });
    const page = await context.newPage();
    await page.goto(url);
    return page;
}

function picker(rows) {
    return heading('其他店铺') + active(card('其他店铺', '<a href="/screen/live/shop?live_room_id=11">大屏</a>')) + `
        <div class="dropDownWrapper-a" hidden>
            <div class="switchAccount-a">切换数据视角</div>
            <div onclick="sessionStorage.logout='1'">退出登录</div>
        </div>
        <div role="dialog" hidden>请选择店铺${rows}</div>
        <script>
            const menu = document.querySelector('.dropDownWrapper-a');
            const dialog = document.querySelector('[role=dialog]');
            document.querySelector('.ecom-dropdown-trigger').onmouseover = event => {
                if (event.isTrusted) menu.hidden = false;
            };
            menu.firstElementChild.onclick = () => { dialog.hidden = false; };
            for (const row of dialog.children) row.onclick = () => {
                sessionStorage.picked = row.firstElementChild.innerText;
                location.replace('/shop');
            };
        </script>`;
}

test('初始化等待登录，切换目标店铺后返回罗盘概览，不需要等待开播', { timeout: 16000 }, async t => {
    let visits = 0;
    const page = await fixture(t, url => {
        if (url.pathname === '/login') return '请登录';
        if (url.pathname !== '/shop/live-overview') return '';
        return ++visits === 1 ? picker(selection('正常营业')) : heading(shop) + last;
    }, origin + '/login');
    const states = [];
    const name = selectShop(page, shop, { onState: state => states.push(state) });
    await page.goto(overview);
    assert.equal(await name, shop);
    assert.ok(states.includes('login'));
    assert.deepEqual(await page.evaluate(() => [sessionStorage.picked, sessionStorage.logout]), [shop, undefined]);
    assert.equal(page.url(), overview);
});

test('重名、停业、无授权的店铺不切换', { timeout: 12000 }, async t => {
    const rows = [selection('停业'), selection('正常营业').replace(shop, shop + '专柜'), selection('正常营业').repeat(2)];
    const page = await fixture(t, () => picker(rows.shift()));
    for (;;) {
        await assert.rejects(selectShop(page, shop), /指定店铺.*(授权|重名|营业)/);
        assert.equal(await page.evaluate(() => sessionStorage.picked), undefined);
        if (!rows.length) break;
        await page.reload();
    }
});

test('等待开播可取消，不使用下方合作主播列表中的大屏', { timeout: 5000 }, async t => {
    const page = await fixture(t, heading(shop) + last + '<table><tr><td>' + ownLink + '</td></tr></table>');
    const controller = new AbortController();
    const task = discoverRoom(page, '', {
        signal: controller.signal, onState: state => { if (state === 'waiting') controller.abort(); }
    });
    await assert.rejects(task, { name: 'AbortError' });
    assert.equal(page.url(), overview);
});

test('只识别本店唯一在播入口，拒绝异常链接、重复房间和合作主播', { timeout: 8000 }, async t => {
    const partner = card(shop + '合作', '<a href="/screen/live/shop?live_room_id=11">大屏</a>');
    const cards = [ownLink + ownLink, ownLink.replace(roomId, roomId + '&live_room_id=11'),
        ownLink.replace(origin, 'https://example.org'), partner, partner + '<div hidden>' + ownLink + '</div>' + ownLink];
    const page = await fixture(t, () => heading(shop) + active(cards.shift()));
    for (const error of [/多个/, /无法识别/, /无法识别/, /未匹配/]) {
        await assert.rejects(discoverRoom(page, shop), error);
        await page.reload();
    }
    assert.deepEqual(await discoverRoom(page, ''), { roomId, shop });
    assert.equal(page.url(), overview);
});

test('动态大屏弹出后核验店名，成功和失败都清理临时标签', { timeout: 12000 }, async t => {
    const url = screen + '&source=compass-live-overview&from_page=%2Fshop%2Flive-overview';
    const button = `<button onclick="setTimeout(() => window.open('${url}', '_blank', 'noopener'), 20)">大屏</button>`;
    let name = '其他店铺';
    const page = await fixture(t, path => path.pathname === '/shop/live-overview' ? heading(shop) + active(card(shop, button)) :
        '<span class="accountName--a">' + name + '</span>');
    await assert.rejects(discoverRoom(page, shop), /店铺|店名/);
    assert.equal(page.context().pages().length, 1);
    name = shop;
    assert.deepEqual(await discoverRoom(page, shop), { roomId, shop });
    assert.equal(page.context().pages().length, 1);
    assert.equal(page.url(), overview);
});

test('同页进入大屏时只读取房间号，不能关闭主标签', { timeout: 6000 }, async t => {
    const button = `<button onclick="location.href='${screen}'">大屏</button>`;
    const page = await fixture(t, path => path.pathname === '/shop/live-overview' ? heading(shop) + active(card(shop, button)) :
        '<span class="accountName--a">' + shop + '</span>');
    assert.deepEqual(await discoverRoom(page, shop), { roomId, shop });
    assert.equal(page.context().pages().length, 1);
    assert.equal(page.url(), screen);
});

const metrics = ['千次观看用户支付金额', '观看-成交率(人数)', '人均观看时长', '投放消耗(店铺绑定)',
    '成交老粉占比', '观看-互动率(人数)', '观看-关注率(人数)', '退款金额占比'];
const products = ['累计用户支付金额', '商品曝光人数', '商品点击人数', '曝光-点击转化率', '点击-成交转化率', '商品千次曝光成交'];

function options(labels, count) {
    const boxes = [...labels, ...Array.from({ length: count }, (_, i) => '其他' + i)];
    return `
        <div class="topBtn--a"><button class="config--a" onclick="openConfig()">核心</button></div>
        <a href="#product">商品</a><button onclick="openConfig()">配置列表</button>
        <div role="columnheader" aria-sort="none" onclick="sort(this)">累计用户支付金额</div>
        <div class="checkboxModalWrap-a" hidden>
            <button onclick="confirmSelection()">确认</button>
            <button onclick="dialog.hidden = true">取消</button>
        </div>
        <script>
            const dialog = document.querySelector('.checkboxModalWrap-a');
            function sendSelection() {
                const names = [...document.querySelectorAll('input:checked')].map(input => input.parentNode.innerText);
                const order = document.querySelector('[role=columnheader]').getAttribute('aria-sort');
                window.report(names, order);
            }
            function openConfig() {
                dialog.hidden = false;
                setTimeout(() => {
                    for (const [i, label] of ${JSON.stringify(boxes)}.entries()) {
                        const box = document.createElement('label');
                        box.innerHTML = '<input type="checkbox" ' + (i >= ${labels.length} ? 'checked' : '') + '>' + label;
                        dialog.appendChild(box);
                    }
                    update();
                }, 120);
            }
            function update() {
                const n = document.querySelectorAll('input:checked').length;
                for (const el of document.querySelectorAll('input')) {
                    el.disabled = !el.checked && n >= ${count} || el.checked && n <= ${count === 12 ? 6 : 1};
                }
            }
            dialog.onchange = update;
            function confirmSelection() { sendSelection(); dialog.hidden = true; }
            function sort(header) {
                header.setAttribute('aria-sort', header.getAttribute('aria-sort') === 'none' ? 'ascending' : 'descending');
                sendSelection();
            }
        </script>`;
}

for (const [role, labels, count] of [['metrics', metrics, 12], ['products', products, 6]]) {
    test('后台标签 ' + role + ' 配置时补齐缺项、去掉多余项，等待正确回传', { timeout: 15000 }, async t => {
        const page = await fixture(t, options(labels, count), screen + (role === 'metrics' ? '#data' : '#product'));
        await page.context().newPage();
        let selected;
        await page.exposeFunction('report', (names, order) => {
            if (role === 'metrics' || order === 'descending') selected = names;
        });
        await configurePage(page, role, { ready: () => Boolean(selected) });
        assert.deepEqual(selected, labels);
        assert.equal(await page.locator('.checkboxModalWrap-a').isVisible(), false);
    });
}

test('已回传正确指标时不修改页面，停止时取消等待', { timeout: 3000 }, async t => {
    const page = await fixture(t, '', screen + '#data');
    await configurePage(page, 'metrics', { ready: () => true });
    const controller = new AbortController();
    const task = configurePage(page, 'metrics', { ready: () => false, signal: controller.signal });
    setTimeout(() => controller.abort(), 80);
    await assert.rejects(task, { name: 'AbortError' });
});

test('商品页恢复时六项表头齐全但罗盘丢失排序，直接恢复倒序并等待回传', { timeout: 5000 }, async t => {
    const headers = products.map(label => '<th>' + label + '</th>').join('');
    const page = await fixture(t, '<button onclick="window.opened = true">配置列表</button><table><tr>' +
        headers + '</tr></table>', screen + '#product');
    let sorted = false;
    await page.exposeFunction('reportSorted', () => { sorted = true; });
    await page.evaluate(() => document.querySelector('th').addEventListener('click', e => {
        e.currentTarget.setAttribute('aria-sort', 'descending');
        window.reportSorted();
    }));
    await configurePage(page, 'products', { signal: AbortSignal.timeout(2400), ready: () => sorted });
    assert.equal(await page.evaluate(() => !!window.opened), false);
    assert.ok(sorted);
});

test('商品页被罗盘重置到数据页时激活商品标签，等待回传', { timeout: 3500 }, async t => {
    const page = await fixture(t, '<a href="#product">商品</a>', screen + '#data');
    await configurePage(page, 'products', { ready: () => page.url().endsWith('#product') });
    assert.equal(page.url(), screen + '#product');
});

test('等待配置弹窗期间收到有效指标时关闭本次打开的弹窗', { timeout: 3500 }, async t => {
    const page = await fixture(t, `<button onclick="dialog.hidden = false">配置列表</button>
        <div id="dialog" class="checkboxModalWrap-example" hidden>
            <button onclick="dialog.hidden = true">取消</button>
        </div>`, screen + '#product');
    let configured = false;
    const task = configurePage(page, 'products', { ready: () => configured });
    await page.locator('#dialog').waitFor({ state: 'visible', timeout: 2000 });
    configured = true;
    await task;
    assert.equal(await page.locator('#dialog').isVisible(), false);
});
