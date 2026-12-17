const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');

test('三个 Chrome 可分别登录、批量初始化、启动和关闭，错误不遮挡店名', { timeout: 45000 }, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-chrome-ui-'));
    const server = new CollectorServer({ dataDir: dir, settingsDir: dir, port: 0, browserCollection: true });
    const { promise, resolve: finish } = Promise.withResolvers();
    let browser;
    t.after(async () => {
        finish();
        t.mock.restoreAll();
        try {
            // 失败时页面可能仍在等初始化响应，不能让服务和 Chrome 互相等待。
            await Promise.all([
                browser?.close(),
                new Promise(resolve => {
                    server.stop(resolve);
                    server.server?.closeAllConnections();
                })
            ]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
        }
    }, { timeout: 15000 });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    browser = await chromium.launch({ channel: 'chrome', headless: true, timeout: 15000 });
    const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
    page.setDefaultTimeout(6500);
    const requests = [];
    const view = server.liveMonitor.view();
    t.mock.method(server.liveMonitor, 'view', () => view);
    for (const action of ['initialize', 'start', 'stop']) {
        t.mock.method(server.liveMonitor, action, async browser => {
            requests.push(browser ? { action, browser } : { action });
            if (action === 'initialize' && requests.length === 1) {
                await Promise.race([promise, delay(8000, null, { ref: false })]);
            }
            for (const id of browser ? [browser] : Object.keys(view.sessions)) {
                if (action === 'initialize') {
                    view.sessions[id] = { state: id === 'chrome' ? 'login' : 'initialized', initializing: true };
                } else if (action === 'start') {
                    view.sessions[id] = id === 'edge' && !browser
                        ? { state: 'error', message: '店铺\u00b7校验失败' }
                        : { state: id === 'firefox' ? 'waiting' : 'ready' };
                } else {
                    view.sessions[id] = { state: 'idle' };
                }
            }
        });
    }
    await page.goto('http://127.0.0.1:' + port);
    const launcher = page.locator('#liveLauncher');
    const card = id => launcher.locator('[data-browser="' + id + '"]');
    const button = name => launcher.getByRole('button', { name, exact: true });
    await launcher.waitFor();
    assert.deepEqual(await launcher.locator('strong').allTextContents(), ['Chrome 01', 'Chrome 02', 'Chrome 03']);
    assert.doesNotMatch(await launcher.innerText(), /油猴|扩展|脚本|Edge|Firefox/);
    await page.getByRole('button', { name: '千川脚本', exact: true }).click();
    const commands = page.getByRole('dialog', { name: '千川脚本' });
    await commands.getByText('暂无在线千川页面').waitFor();
    assert.doesNotMatch(await commands.innerText(), /罗盘|大屏/);
    await commands.getByRole('button', { name: '关闭千川脚本' }).click();
    assert.equal(await button('全部关闭').isDisabled(), true);
    await button('初始化三店').click();
    assert.equal(await button('一键启动').isDisabled(), true);
    finish();
    await card('chrome').getByText('等待登录').waitFor();
    await card('edge').getByText('已初始化').waitFor();
    assert.equal(await button('前往登录 Chrome 01').isEnabled(), true);
    assert.equal(await button('查看窗口 Chrome 02').isEnabled(), true);
    assert.equal(await button('一键启动').isEnabled(), true);
    await button('一键启动').click();
    await card('edge').getByText('店铺 校验失败').waitFor();
    await card('edge').getByText('chikoku鞋类旗舰店', { exact: true }).waitFor();
    await card('firefox').getByText('等待开播').waitFor();
    await card('chrome').getByText('已接入').waitFor();
    await card('chrome').getByText('直播间和商品').waitFor();
    assert.equal(await button('启动 Chrome 01').isVisible(), false);
    assert.equal(await button('初始化三店').isDisabled(), true);
    for (const width of [1440, 1024, 915, 680, 375]) {
        await page.setViewportSize({ width, height: 820 });
        assert.ok(await launcher.evaluate(el => [el, ...el.querySelectorAll('.live-browser, .browser-target')].every(
            item => item.scrollWidth <= item.clientWidth)), '卡片宽度 ' + width);
    }
    await button('重试 Chrome 02').click();
    await card('edge').getByText('已接入').waitFor();
    await button('关闭 Chrome 02').click();
    await card('edge').getByText('待启动').waitFor();
    assert.equal(await card('chrome').getByText('已接入').isVisible(), true);
    await button('全部关闭').click();
    await card('chrome').getByText('待启动').waitFor();
    await button('初始化 Chrome 03').click();
    await card('firefox').getByText('已初始化').waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('live:disconnected')));
    assert.equal(await button('全部关闭').isDisabled(), true);
    assert.equal(await button('一键启动').isDisabled(), true);
    assert.equal(await button('查看窗口 Chrome 03').isDisabled(), true);
    assert.deepEqual(requests, [
        { action: 'initialize' }, { action: 'start' }, { action: 'start', browser: 'edge' },
        { action: 'stop', browser: 'edge' }, { action: 'stop' }, { action: 'initialize', browser: 'firefox' }
    ]);
});
