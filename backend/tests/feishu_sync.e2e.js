const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');
const { config, schedule, fakeFeishu } = require('./feishu-fixture');

test('飞书同步页支持键盘切换、独立下载、失败重传、刷新和窄屏显示', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-feishu-web-'));
    const api = fakeFeishu();
    const roster = schedule();
    let downloads = 0;
    const server = new CollectorServer({
        port: 0, settingsDir: directory, dataDir: directory, feishuFetch: api.fetchImpl,
        browserCollection: {
            async downloadRoster(file) {
                downloads++;
                await fs.writeFile(file, roster.bytes);
            }
        }
    });
    let browser;
    t.after(async () => {
        await browser?.close();
        await new Promise(resolve => server.stop(resolve));
        await fs.rm(directory, { recursive: true, force: true });
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    const { appId, appSecret, ...dest } = config;
    server.settings.read = async () => ({ appId, hasAppSecret: true, resources: [{ id: 'ai-data-roster', ...dest }] });
    server.settings.connectionConfig = async draft => ({ appId, appSecret, ...draft });
    browser = await chromium.launch({ channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(6500);
    await page.goto('http://127.0.0.1:' + port + '/#feishu');
    const tab = page.getByRole('tab', { name: '飞书同步' });
    assert.equal(await tab.getAttribute('aria-selected'), 'true');
    await page.getByRole('tab', { name: '业绩汇总' }).press('ArrowRight');
    assert.equal(await tab.evaluate(button => document.activeElement === button), true);
    await page.locator('#feishuOpen').waitFor();
    assert.equal(await page.getAttribute('#feishuOpen', 'href'), config.documentUrl + '?table=' + config.tableId);
    api.override = () => Response.json({ code: 99991672 });
    await page.getByRole('button', { name: '立即同步' }).click();
    await page.locator('#feishuSyncStatus').filter({ hasText: '权限' }).waitFor();
    api.override = null;
    await page.getByRole('button', { name: '重试上传' }).click();
    await page.locator('#feishuPanel[data-state="completed"]').waitFor();
    assert.equal(downloads, 1);
    assert.deepEqual(api.files.get('file1'), roster.bytes);
    assert.equal(api.records.size, 2);
    await page.locator('#feishuGrid [data-cell="B4"]').filter({ hasText: '小东' }).waitFor();
    await page.locator('#feishuGrid [data-cell="B4"]').click();
    assert.match(await page.locator('#feishuCell').innerText(), /B4\s+小东\s+9:00-12:30/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#feishuCell').isVisible(), false);
    await page.getByRole('button', { name: '关联多维表格' }).click();
    await page.locator('#feishuRecords tbody tr').filter({ hasText: '小东' }).waitFor();
    await page.locator('#feishuFilter').fill('无此人员');
    assert.equal(await page.locator('#feishuRecords tbody button').count(), 0);
    await page.locator('#feishuFilter').fill('小东');
    await page.locator('#feishuRecords tbody button').first().click();
    await page.locator('#feishuGrid [data-cell="B4"].fs-current').waitFor();
    assert.match(await page.locator('#feishuCell').innerText(), /9:00-12:30/);
    await page.reload();
    await page.locator('#feishuGrid [data-cell="B4"]').filter({ hasText: '小东' }).waitFor();
    assert.doesNotMatch(await page.innerText('#feishuPanel'), /test-secret|test-token|\u00b7/);
    for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 });
        assert.ok(await page.locator('#feishuPanel').evaluate(el => el.scrollWidth <= el.clientWidth));
        const tabRows = await page.locator('.dashboard-tabs button:visible').evaluateAll(tabs => new Set(tabs.map(b => b.offsetTop)).size);
        assert.equal(tabRows, 1);
    }
    assert.deepEqual(errors, []);
});
