const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');
const { version: current } = require('../package.json');
const available = { phase: 'available', version: current.replace(/\d+$/, patch => String(Number(patch) + 1)), size: 104857600 };

let browser, server, dir, origin;
test.before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'software-update-ui-'));
    server = new CollectorServer({ dataDir: dir, settingsDir: dir, port: 0, browserCollection: {} });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    origin = 'http://127.0.0.1:' + port;
    browser = await chromium.launch({ channel: 'chrome', headless: true, timeout: 15000 });
});
test.after(async () => {
    await browser?.close();
    await new Promise(resolve => server.stop(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function desktop({ mode, current, deferState, failRead }) {
    let state = { mode, current, phase: 'idle', autoCheck: true };
    const calls = [];
    let change, open;
    const snapshot = patch => {
        state = { ...state, ...patch };
        return state;
    };
    const notify = patch => change(snapshot({ message: '', ...patch }));
    window.fixture = { calls, notify, open: () => open() };
    window.electronAPI = { platform: 'win32', updates: {
        onChange(listener) { change = listener; return () => { change = null; }; },
        onOpen(listener) { open = listener; return () => { open = null; }; },
        async state() {
            if (failRead) {
                failRead = false;
                throw new Error('read failed');
            }
            const initial = state;
            if (deferState) await new Promise(resolve => { window.fixture.finishRead = resolve; });
            return initial;
        },
        async check() {
            calls.push('check');
            return snapshot({ phase: 'checking', message: '' });
        },
        async download() {
            calls.push('download');
            notify({ phase: 'downloading', received: 0 });
            return state;
        },
        async install() {
            calls.push('install');
            return snapshot({ message: '请等待采集完成' });
        },
        async setAutoCheck(value) {
            calls.push(['setAutoCheck', value]);
            if (window.fixture.failSave) throw new Error('save failed');
            return snapshot({ autoCheck: value });
        }
    } };
}

async function dashboard(t, options) {
    const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.origin !== origin || url.pathname.startsWith('/api/update')) errors.push(request.url());
    });
    t.after(async () => {
        await page.close();
        assert.deepEqual(errors, []);
    });
    if (options) await page.addInitScript(desktop, { current, ...options });
    await page.goto(origin);
    const entry = page.locator('.top-actions').getByRole('button', { name: /软件更新/ });
    const panel = page.getByRole('dialog', { name: '软件更新' });
    const action = name => panel.getByRole('button', { name, exact: true });
    const notify = patch => page.evaluate(value => window.fixture.notify(value), patch);
    const calls = () => page.evaluate(() => window.fixture.calls);
    return { page, entry, panel, action, notify, calls };
}

async function preview(page, name) {
    if (!process.env.W_ASSISTANT_UPDATE_PREVIEWS) return;
    const dist = path.join(__dirname, '../dist');
    fs.mkdirSync(dist, { recursive: true });
    await page.screenshot({ path: path.join(dist, 'update-ui-' + name + '.png'), animations: 'disabled' });
}

test('浏览器显示应用图标，不提供桌面更新入口', async t => {
    const { page, entry } = await dashboard(t);
    const logo = page.locator('.brand-title img[src="/logo.jpg"]');
    assert.equal(await logo.isVisible(), true);
    assert.equal(await logo.evaluate(img => img.naturalWidth), 750);
    assert.equal(await page.locator('link[rel="icon"]').getAttribute('href'), '/logo.jpg');
    assert.equal(await entry.count(), 0);
    await page.getByRole('button', { name: '系统设置' }).click();
    assert.equal(await page.getByRole('button', { name: /软件更新/ }).count(), 0);
});

test('手动检查和下载分开，后台进度、校验、安装确认分别展示', async t => {
    const { page, entry, panel, action, notify, calls } = await dashboard(t, { mode: 'portable' });
    assert.equal(await entry.isVisible(), true);
    await entry.click();
    assert.equal(await action('关闭软件更新').evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Control+,');
    assert.equal(await page.locator('#settingsDialog').isVisible(), false);
    assert.ok((await panel.innerText()).includes(current + ' 免安装版'));
    assert.equal(await panel.locator('img').evaluate(img => img.naturalWidth), 750);
    await action('检查更新').click();
    await panel.getByText(/正在检查/).waitFor();
    assert.equal(await action('检查更新').isDisabled(), true);
    await notify(available);
    await panel.getByText('发现新版本 ' + available.version).waitFor();
    assert.deepEqual(await calls(), ['check']);
    assert.equal(await panel.getByRole('progressbar').isVisible(), false);
    await preview(page, 'available');
    await action('下载更新').click();
    await notify({ received: 36700160 });
    const progress = panel.getByRole('progressbar', { name: '下载更新进度' });
    assert.equal(await progress.evaluate(el => el.position), 0.35);
    assert.match(await panel.innerText(), /35%[\s\S]*35\.0 MB \/ 100\.0 MB/);
    await action('后台下载').click();
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await entry.innerText(), '正在下载');
    assert.equal(await entry.evaluate(el => el === document.activeElement), true);
    await notify({ phase: 'ready', received: 104857600 });
    assert.equal(await entry.innerText(), '更新就绪');
    assert.equal(await panel.isVisible(), false);
    assert.deepEqual(await calls(), ['check', 'download']);
    await entry.click();
    await panel.getByText(/已校验/).waitFor();
    await action('重启并更新').click();
    await panel.getByRole('alert').filter({ hasText: '请等待采集完成' }).waitFor();
    assert.deepEqual(await calls(), ['check', 'download', 'install']);
    assert.equal(await action('重启并更新').isEnabled(), true);
    await action('关闭软件更新').click();
    await panel.waitFor({ state: 'hidden' });
});

test('更新事件优先于过时的版本读取，帮助入口不重复检查，错误以纯文本显示并能重试', async t => {
    const { page, entry, panel, action, notify, calls } = await dashboard(t, { mode: 'installer', deferState: true });
    assert.equal(await entry.isVisible(), true);
    await notify(available);
    await page.evaluate(() => window.fixture.open());
    assert.equal(await action('下载更新').isEnabled(), true);
    await page.evaluate(() => window.fixture.finishRead());
    assert.ok((await panel.innerText()).includes(current + ' 安装版'));
    assert.equal(await action('下载更新').isVisible(), true);
    assert.deepEqual(await calls(), []);
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await entry.evaluate(el => el === document.activeElement), true);
    assert.equal(await entry.innerText(), '有新版本');
    await page.locator('#themeDarkBtn').click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const width of [1440, 1024, 940, 820, 550, 390]) {
        await page.setViewportSize({ width, height: 780 });
        assert.equal(await page.locator('.top-bar').evaluate(bar => [bar, ...bar.querySelectorAll('button:not([hidden])')]
            .every(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)), true, '顶栏宽度 ' + width);
    }
    await entry.click();
    await action('下载更新').click();
    await notify({ received: 73400320 });
    await preview(page, 'dark');
    await notify({ phase: 'available', message: '下载\u00b7失败 <b>重试</b>' });
    assert.equal(await panel.getByRole('alert').innerText(), '下载 失败 <b>重试</b>');
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await action('重新下载').click();
    assert.deepEqual(await calls(), ['download', 'download']);
    await notify({ size: undefined, received: 10485760 });
    assert.equal(await panel.getByRole('progressbar').evaluate(el => el.position), -1);
    assert.match(await panel.innerText(), /已下载 10\.0 MB/);
    await notify({ phase: 'ready', received: 104857600 });
    await preview(page, 'ready');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await entry.evaluate(el => el === document.activeElement), true);
});

test('系统设置保留原分类与草稿，自动检查可单独开关', async t => {
    const { page, panel, action, calls } = await dashboard(t, { mode: 'portable' });
    await page.locator('#openSettings').click();
    const settings = page.getByRole('dialog', { name: '系统设置' });
    const draft = settings.locator('#feishuAppId');
    await settings.getByRole('button', { name: '手动配置' }).click();
    await draft.fill('cli_draft');
    const trigger = settings.getByRole('button', { name: '软件更新' });
    assert.equal(await trigger.isVisible(), true);
    await trigger.click();
    const toggle = panel.getByRole('switch', { name: '自动检查更新' });
    assert.equal(await toggle.isChecked(), true);
    await toggle.click();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
    assert.equal(await draft.inputValue(), 'cli_draft');
    await trigger.click();
    assert.equal(await toggle.isChecked(), false);
    await toggle.click();
    await action('关闭软件更新').click();
    assert.deepEqual(await calls(), [['setAutoCheck', false], ['setAutoCheck', true]]);
    await page.evaluate(() => { window.fixture.failSave = true; });
    await trigger.click();
    await toggle.click();
    await panel.getByRole('alert').filter({ hasText: '未保存' }).waitFor();
    assert.equal(await toggle.isChecked(), true);
});

test('读取失败可以重试，本地开发模式没有检查或安装按钮', async t => {
    const { entry, panel, action, calls } = await dashboard(t, { failRead: true });
    await entry.click();
    await panel.getByRole('alert').filter({ hasText: '无法读取' }).waitFor();
    await action('重试').click();
    await panel.getByText(/不支持更新/).waitFor();
    assert.equal(await panel.getByRole('switch').count(), 0);
    assert.deepEqual(await panel.locator('footer').getByRole('button').allInnerTexts(), ['关闭']);
    assert.deepEqual(await calls(), []);
});

test('检查失败后可以重新检查，最新版本无需下载', async t => {
    const { entry, panel, action, notify, calls } = await dashboard(t, { mode: 'installer' });
    await entry.click();
    await action('检查更新').click();
    await notify({ phase: 'error', message: '临时网络故障' });
    await panel.getByRole('alert').filter({ hasText: '临时网络故障' }).waitFor();
    await action('检查更新').click();
    await notify({ phase: 'latest' });
    await panel.getByText('已是最新版本').waitFor();
    assert.equal(await panel.getByRole('alert').count(), 0);
    assert.equal(await action('下载更新').count(), 0);
    assert.deepEqual(await calls(), ['check', 'check']);
});
