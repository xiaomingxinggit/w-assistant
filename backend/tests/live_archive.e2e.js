const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');
const { shops } = require('../src/collector/qianchuan-browser/shop');
const { sample, shop } = require('./live_archive_fixture');
const { parseRoom } = require('../src/collector/live-archive/report');

test('直播大屏选择日期与三店，显示验证和跨页悬浮进度，停止后继续，链接可打开', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-live-web-'));
    const appId = 'cli_fake';
    const wait = Promise.withResolvers();
    let active = true;
    const drivers = {
        async open() { return { page: {}, close: async () => {} }; },
        async collect({ shop: name, signal, progress }) {
            progress(name === shop ? '请在 Chrome 中完成罗盘验证' : '正在采集 2/3 场  42 条商品', {
                phase: 'collecting', sessions: 2, total: 3, products: 42, waitingForVerification: name === shop
            });
            if (active) await Promise.race([wait.promise, new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))]);
            return [parseRoom(shop, sample())];
        },
        async sync() { return { sessions: 1, products: 3, created: 4, updated: 0 }; }
    };
    const server = new CollectorServer({
        port: 0, settingsDir: directory, dataDir: directory, browserCollection: { liveArchive: drivers }
    });
    let browser;
    t.after(async () => {
        wait.resolve();
        await browser?.close();
        await new Promise(resolve => server.stop(resolve));
        await fs.rm(directory, { recursive: true, force: true });
    });
    server.settings.read = async () => ({ appId, hasAppSecret: true, resources: [] });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    const owner = { appId, ownerId: 'ou_fakeuser123456',
        workspace: { folderToken: 'archive', folderUrl: 'https://demo.feishu.cn/drive/folder/archive' } };
    await fs.writeFile(path.join(directory, 'feishu-roster-sheet.json'), JSON.stringify({ version: 2, ...owner }));
    await fs.mkdir(path.join(directory, 'live-archive'), { recursive: true });
    for (const name of shops) await fs.writeFile(path.join(directory, 'live-archive', name + '.json'), JSON.stringify({
        shop: name, ready: true, ...owner, appToken: 'fake', url: 'https://demo.feishu.cn/base/fake', tables: { data: 'dat', product: 'pro' }
    }));
    browser = await chromium.launch({ channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(4000);
    await page.goto('http://127.0.0.1:' + port + '/#feishu-live');
    const el = selector => page.locator(selector);
    await el('#archivePanel').waitFor();
    await el('#archiveShops input').first().waitFor();
    assert.equal(await el('#archiveShops input:checked').count(), 1);
    assert.equal(await el('#archiveShops input:checked').getAttribute('value'), shop);
    assert.equal(await el('#archiveShops a').first().getAttribute('href'), 'https://demo.feishu.cn/base/fake?table=dat');
    await el('#archiveFrom').fill('2026-11-02');
    await el('#archiveTo').fill('2026-11-03');
    await el('#archiveAll').check();
    await el('#archiveStart').click();
    await el('#archiveFloat').waitFor();
    await el('#verificationNotice').waitFor();
    assert.equal(await el('#archiveFloat li').count(), 3);
    const handle = await el('#archiveCount').boundingBox();
    const position = await el('#archiveFloat').boundingBox();
    await page.mouse.move(handle.x + 12, handle.y + 5);
    await page.mouse.down();
    await page.mouse.move(handle.x - 100, handle.y - 66, { steps: 8 });
    await page.mouse.up();
    assert.ok((await el('#archiveFloat').boundingBox()).x < position.x - 90);
    assert.equal((await server.liveArchive.view()).job.from, '2026-11-02');
    assert.equal((await server.liveArchive.view()).job.shops.length, 3);
    if (process.env.ARCHIVE_SCREENSHOTS) await page.screenshot({ path: 'dist/live-archive-screen.png' });
    await page.getByRole('tab').first().click();
    await el('#archiveFloat').waitFor();
    await el('#archiveJump').click();
    await el('#archivePanel').waitFor();
    await el('#archiveToggle').click();
    assert.equal(await el('#archiveFloat ol').isVisible(), false);
    await el('#archiveToggle').click();
    assert.ok(await el('#archiveFloat ol').isVisible());
    await el('#archiveStop').click();
    await el('#archiveResume').waitFor();
    assert.equal(await el('#verificationNotice').isVisible(), false);
    await page.reload();
    await el('#archiveResume').waitFor();
    await el('#archiveFrom').fill('2026-10-01');
    await el('#archiveShops input').first().uncheck();
    await el('#archiveResume').click();
    await el('#archiveFloat').waitFor();
    assert.equal(await el('#archiveFrom').inputValue(), '2026-11-02');
    assert.equal(await el('#archiveShops input:checked').count(), 3);
    active = false;
    wait.resolve();
    await el('#archivePanel[data-state="completed"]').waitFor();
    assert.match(await el('#archiveStatus').innerText(), /3 场.*9 条商品/);
    assert.doesNotMatch(await el('#archivePanel').innerText(), /ou_fake|cli_fake|\u00b7/);
    assert.equal(await el('#archiveFloat').isVisible(), false);
    for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 });
        assert.ok(await el('#feishuPanel').evaluate(node => node.scrollWidth <= node.clientWidth));
        if (process.env.ARCHIVE_SCREENSHOTS) await page.screenshot({ path: 'dist/live-archive-' + width + '.png', fullPage: true });
    }
    await el('#feishuRosterMode').click();
    await el('#feishuRosterSection').waitFor();
    assert.deepEqual(errors, []);
});
