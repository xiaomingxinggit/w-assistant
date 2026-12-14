const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { createCollectionStatus } = require('../src/collector/collection-status');

const card = '#w-assistant-collection-status';
const qc = 'https://qianchuan.jinritemai.com/home';
const compass = 'https://compass.jinritemai.com/shop';
const userscript = path.resolve(__dirname, '../../frontend/src/douyin_sentinel.user.js');

async function fixture(t) {
    const browser = await chromium.launch({
        channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking']
    });
    t.after(() => browser.close());
    const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
    context.setDefaultTimeout(3000);
    await context.route('**/*', route => route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><style>body { height: 200vh } button {position:fixed; inset:0; width:100%; height:100%}</style>
            <button onclick="this.textContent='已点击'">报表</button><iframe srcdoc="<p>内嵌页面</p>"></iframe>`
    }));
    return { context, page: await context.newPage(), status: createCollectionStatus() };
}

test('抖店、千川和罗盘导航保持同一条采集状态，浮层固定在右上偏移处并且允许点击穿透', async t => {
    const { context, page, status } = await fixture(t);
    const existing = await context.newPage();
    await existing.goto(qc);
    status.update({ title: '千川商品 1/3 店', message: '正在打开抖店', state: 'running' });
    status.attach(page);
    status.attach(page);
    const overlay = page.locator(card);
    for (const url of ['https://fxg.jinritemai.com/ffa/mshop/homepage/index', qc, compass]) {
        await page.goto(url);
        await overlay.getByText('正在打开抖店').waitFor();
        assert.equal(await overlay.count(), 1);
        assert.equal(await page.frames()[1].locator(card).count(), 0);
    }
    assert.equal(await existing.locator(card).count(), 0);
    await page.evaluate(() => scrollTo(0, 500));
    const rect = await overlay.boundingBox();
    assert.equal(page.viewportSize().width - rect.x - rect.width, 387);
    assert.equal(rect.y, 210);
    await page.mouse.click(rect.x + 40, rect.y + 30);
    assert.equal(await page.locator('button').textContent(), '已点击');
    await page.setViewportSize({ width: 320, height: 240 });
    const small = await overlay.boundingBox();
    assert.ok(small.x >= 0 && small.y >= 0 && small.x + small.width <= 320 && small.y + small.height <= 240);
    await page.goto('https://qianchuan.jinritemai.com.example.org/');
    assert.equal(await overlay.count(), 0);
    await page.goto(qc);
    await overlay.waitFor();
    status.dispose();
    await overlay.waitFor({ state: 'detached' });
    await page.reload();
    assert.equal(await overlay.count(), 0);
});

test('进度条使用实际条数，验证、重试或无总数时不误报百分比', async t => {
    const { page, status } = await fixture(t);
    await page.goto(compass);
    status.attach(page);
    const overlay = page.locator(card);
    const bar = overlay.getByRole('progressbar');
    const update = (message, state = 'running') => status.update({ title: '商品总榜 实时', message, state });
    update('第 1/3 页 已采集 20/50 条');
    assert.equal(await bar.getAttribute('aria-valuenow'), '40');
    update('第 2 页加载失败，正在重试 1/3');
    await overlay.getByText(/正在重试/).waitFor();
    assert.equal(await bar.count(), 0);
    update('请完成罗盘验证', 'waiting');
    await overlay.getByText('待验证').waitFor();
    assert.equal(await bar.count(), 0);
    update('第 2 页\u00b7已采集 40 条 <img>');
    await overlay.getByText('第 2 页 已采集 40 条 <img>').waitFor();
    assert.equal(await overlay.locator('img').count(), 0);
    assert.equal(await bar.count(), 0);
    update('第 3/3 页 已采集 50/50 条');
    assert.equal(await bar.getAttribute('aria-valuenow'), '100');
    status.dispose();
});

async function checkPanelLayout(page, panel) {
    for (const width of [1440, 1024]) {
        await page.setViewportSize({ width, height: 900 });
        const box = await panel.boundingBox();
        const status = await page.locator(card).boundingBox();
        assert.equal(width - status.x - status.width, 387);
        assert.ok(box.x >= 0 && box.x + box.width <= width);
        assert.ok(box.x + box.width <= status.x || box.x >= status.x + status.width, '面板和状态卡重叠');
    }
}

test('罗盘大屏采集响应后展开面板仍可看到状态卡', async t => {
    const { page } = await fixture(t);
    await page.goto('https://compass.jinritemai.com/screen/live/shop?live_room_id=1234');
    await page.evaluate(() => { window.GM_getValue = (_, fallback) => fallback; });
    await page.route('**/compass_api/**', route => route.fulfill({ json: { data: { pay_amt: { value: 12345 } } } }));
    await page.addScriptTag({ path: userscript });
    await page.evaluate(() => fetch('/compass_api/shop/live/live_screen/core_data?room_id=1234').then(r => r.json()));
    await page.locator(card).getByText(/已采集 1 条/).waitFor();
    await page.locator('#douyin-sentinel-toggle').click();
    await checkPanelLayout(page, page.locator('#douyin-sentinel-panel'));
});

test('独立油猴在面板收起时保留暂停状态，停止后移除，空闲时不清除自动化进度', async t => {
    const { page, status } = await fixture(t);
    await page.goto(qc);
    await page.evaluate(() => {
        window.GM_getValue = (_, fallback) => fallback;
        window.GM_setValue = () => {};
        window.GM_listValues = () => [];
        sessionStorage.setItem('xiaozhushou:qianchuan:v1:job', JSON.stringify({
            id: 'paused', type: 'performance', shops: ['chikoku官方旗舰店'], shopIndex: 0,
            paused: true, error: '请核对店铺', startDate: '2026-12-01', endDate: '2026-12-02'
        }));
    });
    await page.addScriptTag({ path: userscript });
    const panel = page.locator('#xiaozhushou-qianchuan');
    const overlay = page.locator(card);
    await checkPanelLayout(page, panel.locator('.wrap'));
    await panel.locator('#close').click();
    await overlay.getByText('已暂停').waitFor();
    await overlay.getByText('请核对店铺').waitFor();
    await panel.locator('.toggle').click();
    await panel.locator('#stop').click();
    await overlay.waitFor({ state: 'detached' });
    await panel.locator('#close').click();
    status.attach(page);
    status.update({ title: '千川商品 1/3 店', message: '素材 10/50', state: 'running' });
    await overlay.getByText('素材 10/50').waitFor();
    await panel.locator('.toggle').click();
    await checkPanelLayout(page, panel.locator('.wrap'));
    await panel.locator('#productTab').click();
    assert.equal(await overlay.getByRole('progressbar').getAttribute('aria-valuenow'), '20');
    status.dispose();
});
