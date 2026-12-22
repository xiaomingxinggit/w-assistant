const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');
const { setupApi } = require('./feishu-setup-fixture');
const { schedule } = require('./feishu-fixture');

test('手动配置后新建同步文件夹、更新排班，重开和重新绑定原应用都能找回原表', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-setup-ui-'));
    const api = setupApi();
    const books = [schedule('小东'), schedule('小林')];
    let downloads = 0;
    const server = new CollectorServer({
        port: 0, dataDir: path.join(dir, 'data'), settingsDir: path.join(dir, 'settings'),
        browserCollection: { async downloadRoster(file) { await fs.writeFile(file, books[downloads++].bytes); } },
        feishuFetch: async (url, options) => {
            if (url === 'https://accounts.feishu.cn/oauth/v3/token') return Response.json({ code: 0, access_token: 'fake' });
            if (url.endsWith('/records/search?page_size=1')) return Response.json({ code: 0, data: { items: [] } });
            return api.fetchImpl(url, options);
        }
    });
    let browser;
    t.after(async () => {
        await browser?.close();
        await new Promise(resolve => server.stop(resolve));
        await fs.rm(dir, { recursive: true, force: true });
    });
    const { port } = await new Promise((resolve, reject) => server.start((e, info) => e ? reject(e) : resolve(info)));
    browser = await chromium.launch({ channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + port + '/#feishu');
    await page.locator('#feishuConfigure').click();
    const dialog = page.locator('#settingsDialog');
    const init = dialog.getByRole('button', { name: '初始化同步' });
    const confirm = dialog.getByRole('button', { name: '确认创建' });
    await dialog.getByRole('button', { name: '手动配置' }).click();
    await page.locator('#feishuAppId').fill(api.appId);
    await page.locator('#feishuAppSecret').fill(api.appSecret);
    assert.equal(await init.count(), 1);
    assert.equal(await init.isDisabled(), true);
    await page.locator('#saveFeishuSettings').click();
    await init.click();
    await confirm.waitFor();
    assert.equal(api.created, 0);
    assert.equal(downloads, 0);
    assert.match(await dialog.innerText(), /排班助手/);
    assert.match(await dialog.innerText(), /小助手同步/);
    assert.ok((await dialog.innerText()).includes(api.ownerId));
    assert.doesNotMatch(await dialog.innerText(), /test-secret|private@example|\u00b7/);
    for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        assert.ok(await dialog.locator('.settings-content:visible').evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await confirm.isVisible(), false);
    await init.click();
    await confirm.waitFor();
    await page.locator('#feishuAppId').fill('cli_other');
    assert.equal(await confirm.isVisible(), false);
    assert.equal(api.created, 0);
    await page.locator('#feishuAppId').fill(api.appId);
    await init.click();
    await confirm.click();
    await dialog.getByText('已绑定', { exact: true }).waitFor();
    const folder = dialog.getByRole('link', { name: '打开同步文件夹' });
    const folderUrl = 'https://example.feishu.cn/drive/folder/fldAssistant';
    assert.equal(await folder.getAttribute('href'), folderUrl);
    assert.equal(api.created, 1);
    assert.equal(downloads, 0);
    assert.equal(await page.locator('#feishuAppSecret').inputValue(), '');
    await page.keyboard.press('Escape');
    await page.locator('#feishuOpen').waitFor();
    const url = await page.locator('#feishuOpen').getAttribute('href');
    assert.equal(url, 'https://example.feishu.cn/base/sampleBase?table=sampleTable');
    for (const name of ['小东', '小林']) {
        await page.locator('#feishuStart').click();
        await page.locator('#feishuGrid [data-cell="B4"]').filter({ hasText: name }).waitFor();
        assert.equal([...api.records.values()].find(row => row.岗位 === '主播').人员, name);
        assert.equal(api.owners.get('native1'), api.ownerId);
    }
    assert.equal(downloads, 2);
    assert.equal(api.imported, 1);
    assert.deepEqual(await server.feishuSync.preview(), books[1].bytes);
    await page.reload();
    await page.locator('#feishuGrid [data-cell="B4"]').filter({ hasText: '小林' }).waitFor();
    await page.locator('#openSettings').click();
    await dialog.getByText('已绑定', { exact: true }).waitFor();
    assert.equal(await init.isVisible(), false);
    assert.equal(api.created, 1);
    await dialog.getByRole('button', { name: '解除绑定', exact: true }).click();
    await dialog.getByRole('button', { name: '确认解除' }).click();
    await dialog.getByRole('button', { name: '扫码连接飞书' }).waitFor();
    await dialog.getByRole('button', { name: '手动配置' }).click();
    await page.locator('#feishuAppId').fill(api.appId);
    await page.locator('#feishuAppSecret').fill(api.appSecret);
    await page.locator('#saveFeishuSettings').click();
    await init.click();
    const restore = dialog.getByRole('button', { name: '确认恢复' });
    await restore.waitFor();
    assert.match(await dialog.innerText(), /小助手同步/);
    assert.doesNotMatch(await dialog.innerText(), /创建|转交/);
    await restore.click();
    assert.equal(await folder.getAttribute('href'), folderUrl);
    assert.equal(await dialog.getByRole('link', { name: '打开多维表格' }).getAttribute('href'), url);
    assert.equal(api.created, 1);
    assert.equal(api.imported, 1);
    assert.equal(downloads, 2);
    assert.equal([...api.records.values()].find(row => row.岗位 === '主播').人员, '小林');
    assert.deepEqual(errors, []);
});
