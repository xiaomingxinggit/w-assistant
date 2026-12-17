const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');

const origin = 'https://compass.jinritemai.com';
const overview = origin + '/shop/live-overview';
const token = '550716d3-299d-4bdb-975f-2884cb5e864f';
const marker = '#w-assistant-live=' + token;
const dashboard = '/screen/live/shop?live_room_id=7123456789012345678';
const header = '<div id="compass-shop-header"><div class="ecom-dropdown-trigger"><div class="userName-a">本店旗舰店</div></div></div>';
const previous = '<div class="lastRoomContainer-b">近一场直播 本店旗舰店</div>';
const table = '<table><tr><td>合作 直播中</td><td><a href="' + dashboard + '">大屏</a></td></tr></table>';
const card = (name, button) => '<div class="card-a"><div class="nickname-b">' + name + '</div>直播中' + button + '</div>';
const active = cards => '<div class="livingContainer-c"><div class="name-d">正在直播</div>' + cards + '</div>';
const button = '<button data-marker-key="activity-task-screen" onclick="setTimeout(() => openScreen(\'' +
    dashboard + '&amp;live_app_id=2079&amp;source=compass-live-overview&amp;from_page=%2Fshop%2Flive-overview\', \'_blank\', \'noopener\'), 20)">大屏</button>';

async function fixture(t, content, approve = () => true) {
    const browser = await chromium.launch({
        channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking']
    });
    t.after(() => browser.close());
    const context = await browser.newContext({ serviceWorkers: 'block' });
    context.setDefaultTimeout(5200);
    let loads = 0;
    await context.route('**/*', route => {
        const onOverview = route.request().url().startsWith(overview);
        const body = onOverview ? header + content(++loads) + table : '<div class="accountName--test">本店旗舰店</div>';
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html>' + body });
    });
    const reports = [];
    const page = await context.newPage();
    await page.exposeFunction('report', data => {
        reports.push(data);
        return approve(data);
    });
    await context.addInitScript(() => {
        window.openScreen = window.open.bind(window);
        window.GM_getValue = (key, fallback) => JSON.parse(localStorage.getItem(key)) ?? fallback;
        window.GM_setValue = (key, value) => localStorage.setItem(key, JSON.stringify(value));
        window.GM_deleteValue = key => localStorage.removeItem(key);
        window.GM_xmlhttpRequest = async options => {
            if (!options.url.endsWith('/api/sentinel/live-monitor')) return;
            const data = JSON.parse(options.data);
            const result = await window.report(data);
            window.lastReport = data;
            window.lastReply = result;
            const response = typeof result === 'boolean' ? { accepted: result } : result;
            options.onload({ status: 200, responseText: JSON.stringify(response) });
        };
        window.originalOpen = window.open;
        const later = window.setTimeout;
        window.setTimeout = (fn, ms, ...args) => later(fn, Math.min(100, ms), ...args);
    });
    await context.addInitScript({ path: path.resolve(__dirname, '../../frontend/src/douyin_sentinel.user.js') });
    await page.goto(overview + marker);
    return { page, reports, context };
}

test('概览等待本店开播，忽略合作列表，只在原标签进入本店按钮动态打开的大屏', async t => {
    const { page, reports, context } = await fixture(t, count => count === 1 ? previous :
        active(card('合作店', button) + card('本店旗舰店', button)));
    await page.waitForURL(url => url.pathname === '/screen/live/shop');
    assert.equal(new URL(page.url()).searchParams.get('live_room_id'), '7123456789012345678');
    assert.equal(context.pages().length, 1);
    assert.equal(reports.filter(r => r.waiting).length, 1);
    assert.deepEqual(reports.filter(r => r.roomId), [{ token, roomId: '7123456789012345678', error: '' }]);
});

test('总控拒绝房间时不会跳转或留下弹窗拦截', async t => {
    const { page, context } = await fixture(t, () => active(card('本店旗舰店', button)), data => !data.roomId);
    await page.getByText('总控未确认直播间').waitFor();
    assert.equal(page.url(), overview + marker);
    assert.equal(context.pages().length, 1);
    assert.equal(await page.evaluate(() => window.open === window.originalOpen), true);
});

test('同时出现两个本店在播入口不猜测场次，隐藏项和相似店名不参与匹配', async t => {
    const { page, reports } = await fixture(t, () => active(card('本店旗舰店', button) + card('本店旗舰店', button)));
    await page.getByText(/多个.*直播间/).waitFor();
    assert.ok(!reports.some(r => r.roomId));
    assert.equal(page.url(), overview + marker);
});

test('活动卡片只接受罗盘同源且房间号唯一的大屏地址', async t => {
    const link = '<a href="' + dashboard + '&amp;live_room_id=99">大屏</a>';
    const { page, reports } = await fixture(t, () => active('<div hidden>' + card('本店旗舰店', button) + '</div>' +
        card('本店旗舰店合作', button) + card('本店旗舰店', link)));
    await page.getByText(/无法识别.*大屏/).waitFor();
    assert.ok(!reports.some(r => r.roomId));
    assert.equal(page.url(), overview + marker);
});

const target = 'chikoku鞋类旗舰店';
const assigned = () => ({ accepted: true, shop: target });
const roomLink = id => '<a href="/screen/live/shop?live_room_id=' + id + '">大屏</a>';
const entry = (name, status = '正常营业') =>
    '<div class="index_roleItem__a"><div class="index_introName__a">' + name + '</div>' + status + '</div>';

function picker(rows, action = '') {
    return active(card('本店旗舰店', roomLink('11'))) + `
        <div class="dropDownWrapper-a" hidden>
            <div class="switchAccount-a">切换数据视角</div>
            <div onclick="sessionStorage.logout='1'">退出登录</div>
        </div>
        <div role="dialog" hidden>请选择店铺${rows}</div>
        <script>
            const menu = document.querySelector('.dropDownWrapper-a');
            const dialog = document.querySelector('[role="dialog"]');
            document.querySelector('.ecom-dropdown-trigger').onclick = () => { menu.hidden = false; };
            menu.firstElementChild.onclick = () => { dialog.hidden = false; };
            for (const row of dialog.children) row.onclick = () => {
                sessionStorage.picked = (sessionStorage.picked || '') + row.firstElementChild.innerText;
                ${action}
            };
        </script>`;
}

test('指定店铺只点击唯一的在营同名店，切店回到罗盘主页后在原标签核对新店名再选房', async t => {
    const source = picker(entry(target + '分店') + entry(target) + entry('其他店'), "location.replace('/shop')");
    const switched = '<script>document.querySelector(".userName-a").innerText="' + target + '"</script>';
    const { page, reports } = await fixture(t, count => count === 1 ? source :
        switched + active(card(target, roomLink('22'))), assigned);
    await page.waitForURL(url => url.pathname === '/screen/live/shop');
    assert.deepEqual(reports.filter(r => r.roomId), [{ token, roomId: '22', error: '', shop: target }]);
    assert.deepEqual(await page.evaluate(() => [sessionStorage.picked, sessionStorage.logout]), [target, undefined]);
});

test('指定店铺已经匹配时直接等待开播，等待回执携带经过核对的店名', async t => {
    const { page, reports } = await fixture(t, () => previous, data => ({
        accepted: !data.waiting, shop: '本店旗舰店'
    }));
    await page.waitForFunction(() => window.lastReport?.waiting);
    assert.deepEqual(reports.filter(r => r.waiting), [{ token, waiting: true, shop: '本店旗舰店' }]);
});

test('未授权、隐藏、停业或重名店都不切换，也不接入原店房间', async t => {
    const rows = [entry('其他店') + '<div hidden>' + entry(target) + '</div>', entry(target, '停业'),
        entry(target) + entry(target)];
    const { page, reports } = await fixture(t, count => picker(rows[count - 1]), assigned);
    for (let i = 0; i < rows.length; i++) {
        if (i) await page.reload();
        await page.getByText(/指定店铺.*(授权|可用|重名|营业|唯一|重复)/).waitFor();
        assert.equal(await page.evaluate(() => sessionStorage.picked), undefined);
        assert.equal(page.url(), overview + marker);
    }
    assert.equal(reports.filter(r => r.error).length, 3);
    assert.ok(!reports.some(r => r.roomId));
});

test('切店刷新后店名仍不匹配时提示失败，避免循环点击或上报其他店房间', async t => {
    const { page, reports } = await fixture(t, () => picker(entry(target),
        "if (sessionStorage.picked === '" + target + "') location.reload()"), assigned);
    await page.getByText(/切换店铺失败|店铺切换失败/).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.picked), target);
    assert.ok(!reports.some(r => r.roomId));
});

test('仅悬浮展开菜单且原页切换清除地址标记时，仍按指定店铺查找大屏', async t => {
    const source = picker(entry(target), [
        'history.replaceState(null, "", location.pathname);',
        'document.querySelector(".userName-a").innerText = "' + target + '";',
        'document.querySelector(".nickname-b").innerText = "' + target + '";',
        'document.querySelector(".card-a a").href = "' + dashboard + '";'
    ].join('\n')).replace("'.ecom-dropdown-trigger').onclick", "'.ecom-dropdown-trigger').onmouseover");
    const { page, reports } = await fixture(t, () => source, assigned);
    await page.waitForURL(url => url.pathname === '/screen/live/shop');
    assert.deepEqual(reports.filter(r => r.roomId), [{ token, roomId: '7123456789012345678', error: '', shop: target }]);
});

test('店铺弹窗出现后任务失效时取消点击，不进入其他直播间', async t => {
    let approved = true;
    const { page, reports } = await fixture(t, () => picker(entry(target)), () => {
        const reply = approved ? assigned() : { accepted: false };
        approved = false;
        return reply;
    });
    await page.waitForFunction(() => window.lastReply?.accepted === false);
    assert.equal(reports.length, 2);
    assert.equal(await page.evaluate(() => sessionStorage.picked), undefined);
    assert.ok(!reports.some(r => r.roomId));
});
