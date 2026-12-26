const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright-core');
const qr = require('qrcode-generator');
const { CollectorServer } = require('../src/collector/server');
const { setupApi } = require('./feishu-setup-fixture');
const { schedule } = require('./feishu-fixture');

const code = qr(0, 'M');
code.addData('https://example.invalid/scan/fixture');
code.make();
const qrCode = 'data:image/svg+xml;base64,' + Buffer.from(code.createSvgTag()).toString('base64');
const url = 'https://example.feishu.cn/base/sampleBase?table=sampleTable';
const folderUrl = 'https://example.feishu.cn/drive/folder/fldPersonal';
const permissionUrl = 'https://open.feishu.cn/app/cli_example/auth';
const endpoint = '/api/feishu/sync/connect';
const expiresAt = () => Date.now() + 60000;
const waiting = sessionId => ({ sessionId, phase: 'waiting', qrCode, expiresAt: expiresAt() });
const owner = { appName: '排班\u00b7助手', ownerName: '小\u00b7林', ownerId: 'ou_' + '1'.repeat(48) };
const api = setupApi();
const scanned = Promise.withResolvers();
let server, browser, origin, directory;

test.before(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-connect-'));
    server = new CollectorServer({
        port: 0, settingsDir: directory, dataDir: directory,
        browserCollection: { downloadRoster: file => fs.writeFile(file, schedule().bytes) },
        async feishuFetch(url, options) {
            if (url !== 'https://accounts.feishu.cn/oauth/v1/app/registration') return api.fetchImpl(url, options);
            if (options.body.get('action') === 'begin') {
                return Response.json({ device_code: 'fixture-code', expires_in: 90,
                    verification_uri_complete: 'https://accounts.feishu.cn/example?test=fixture' });
            }
            await scanned.promise;
            return Response.json({ client_id: api.appId, client_secret: api.appSecret, user_info: { open_id: api.ownerId } });
        }
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    origin = 'http://127.0.0.1:' + port;
    browser = await chromium.launch({ channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking'] });
});

test.after(async () => {
    await browser?.close();
    if (server) await new Promise(resolve => server.stop(resolve));
    if (directory) await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
});

async function dashboard(t) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const errors = [];
    page.setDefaultTimeout(5500);
    page.on('pageerror', error => errors.push(error.message));
    t.after(async () => {
        await page.close();
        assert.deepEqual(errors, []);
    });
    const dialog = page.getByRole('dialog', { name: '系统设置' });
    const button = name => dialog.getByRole('button', { name, exact: true });
    const scan = button('扫码连接飞书');
    const image = dialog.getByRole('img', { name: /二维码/ });
    const requestFor = action => page.waitForRequest(r => r.url() === origin + endpoint && r.postDataJSON().action === action);
    return { page, dialog, button, scan, image, requestFor, errors };
}

async function settings(t, respond, initial = {}) {
    const ui = await dashboard(t);
    const { page, button, errors } = ui;
    const state = { url: '', state: 'idle', bindingRevision: 'revision-1', ...initial };
    const calls = [];
    await page.clock.install();
    await page.route('**/api/settings/feishu', route => route.fulfill({ json: {
        appId: state.url || state.canDisconnect ? 'cli_example' : '',
        hasAppSecret: Boolean(state.url || state.canDisconnect),
        resources: state.url ? [{ id: 'roster', documentUrl: state.url, appToken: 'sampleBase', tableId: 'sampleTable' }] : [],
        bindingRevision: 'draft-1'
    } }));
    await page.route('**/api/feishu/sync', route => route.fulfill({ json: state }));
    await page.route('**' + endpoint, async route => {
        const request = route.request();
        if (request.method() !== 'POST') errors.push(request.method());
        const data = request.postDataJSON();
        calls.push(data);
        const json = await respond(data, state);
        await route.fulfill({ json, status: json.status || 200 });
    });
    await page.goto(origin);
    await page.locator('#openSettings').click();
    await button(state.pendingConnection ? '继续连接' : state.canDisconnect ? '解除绑定' : '扫码连接飞书').waitFor();
    return { ...ui, calls };
}

test('扫码授权个人云盘建表，正常同步无需再扫码，恢复原应用重新授权后复用原表', async t => {
    const { page, dialog, button, scan, image } = await dashboard(t);
    page.setDefaultTimeout(15000);
    await page.goto(origin + '/#feishu');
    await page.locator('#feishuConfigure').click();
    await scan.click();
    await image.waitFor();
    assert.match(await dialog.innerText(), /重装.*选择原.*应用/);
    const registration = await image.getAttribute('src');
    assert.match(registration, /^data:image\/svg\+xml;base64,/);
    assert.ok(await image.evaluate(async el => {
        await el.decode();
        return el.naturalWidth > 0 && el.clientWidth === Math.min(el.naturalWidth, 288);
    }));
    const authorization = Promise.withResolvers();
    api.driveApproval = authorization.promise;
    scanned.resolve();
    await dialog.getByText(/云盘/).waitFor();
    assert.match(await dialog.innerText(), /同一.*账号.*扫码/);
    assert.doesNotMatch(await dialog.innerText(), /重装/);
    assert.match(await image.getAttribute('src'), /^data:image\/svg\+xml;base64,/);
    assert.notEqual(await image.getAttribute('src'), registration);
    authorization.resolve();
    await button('确认创建').waitFor();
    assert.equal(api.created, 0);
    assert.match(await dialog.innerText(), /云盘.*小助手同步/);
    assert.ok((await dialog.innerText()).includes(api.ownerId));
    assert.doesNotMatch(await dialog.innerHTML(), /fixture-code|personal-code|personal-token|test-secret|test-token|private@example/);
    await button('确认创建').click();
    const open = dialog.getByRole('link', { name: '打开多维表格' });
    const folder = dialog.getByRole('link', { name: '打开同步文件夹' });
    const toolbarFolder = page.locator('#feishuRosterSection').getByRole('link', { name: '打开同步文件夹' });
    await open.waitFor();
    assert.equal(await open.getAttribute('href'), url);
    assert.equal(await folder.getAttribute('href'), folderUrl);
    await page.keyboard.press('Escape');
    assert.equal(await toolbarFolder.getAttribute('href'), folderUrl);
    assert.equal(await page.locator('#feishuOpen').getAttribute('href'), url);
    await page.locator('#feishuStart').click();
    await page.locator('#feishuGrid [data-cell="B4"]').filter({ hasText: '小东' }).waitFor();
    assert.equal(api.owners.get('native1'), api.ownerId);
    assert.equal(api.records.size, 2);
    assert.equal(api.driveScans, 1);
    await page.reload();
    await page.locator('#openSettings').click();
    await open.waitFor();
    assert.equal(api.created, 1);
    await button('解除绑定').click();
    await button('确认解除').click();
    await scan.waitFor();
    assert.equal(await folder.isVisible(), false);
    assert.equal((await server.settings.read()).hasAppSecret, false);
    assert.equal(await server.feishuSync.preview(), null);
    assert.equal(api.records.size, 2);
    await page.keyboard.press('Escape');
    await page.locator('#feishuConfigure').waitFor();
    assert.equal(await toolbarFolder.isVisible(), false);
    assert.equal(await page.locator('#feishuGrid').getByText(/小东/).isVisible(), false);
    await page.locator('#feishuConfigure').click();
    const reauthorization = Promise.withResolvers();
    api.driveApproval = reauthorization.promise;
    await scan.click();
    await dialog.getByText(/云盘/).waitFor();
    assert.equal(await image.isVisible(), true);
    reauthorization.resolve();
    await button('确认恢复').waitFor();
    assert.equal(api.driveScans, 2);
    assert.match(await dialog.innerText(), /云盘.*小助手同步/);
    assert.doesNotMatch(await dialog.innerText(), /创建|转交/);
    await button('确认恢复').click();
    assert.equal(await folder.getAttribute('href'), folderUrl);
    assert.equal(await open.getAttribute('href'), url);
    assert.equal(api.created, 1);
    assert.equal(api.imported, 1);
    assert.equal(api.records.size, 2);
    await page.keyboard.press('Escape');
    await page.locator('#feishuStart').click();
    await page.locator('#feishuGrid [data-cell="B4"]').filter({ hasText: '小东' }).waitFor();
    assert.equal(api.imported, 1);
    assert.equal(api.records.size, 2);
    await server.settings.patch({ appSecret: '' });
    await page.reload();
    await page.locator('#openSettings').click();
    await button('扫码恢复').click();
    await button('确认恢复').click();
    await open.waitFor();
    assert.equal(api.driveScans, 3);
    assert.equal(api.created, 1);
    assert.equal(api.imported, 1);
    await button('解除绑定').click();
    await button('确认解除').click();
    await scan.waitFor();
});

test('云盘授权码过期后保留应用，可继续授权或取消', async t => {
    const { page, dialog, button, scan, image, calls } = await settings(t, ({ action }, state) => {
        const sessionId = 'drive';
        if (action === 'cancel') return { phase: 'cancelled', sessionId };
        if (!state.pendingConnection) {
            state.pendingConnection = true;
            return waiting(sessionId);
        }
        return { ...waiting(sessionId), personalDrive: true };
    });
    await scan.click();
    await image.waitFor();
    await page.clock.fastForward(2000);
    await dialog.getByText(/云盘/).waitFor();
    await page.clock.fastForward(65000);
    await button('继续连接').waitFor();
    assert.equal(await image.isVisible(), false);
    await page.clock.setSystemTime(new Date());
    await button('继续连接').click();
    await image.waitFor();
    await button('取消').click();
    await button('继续连接').waitFor();
    assert.equal(await image.isVisible(), false);
    assert.deepEqual(calls.at(-1), { action: 'cancel', sessionId: 'drive' });
    assert.equal(calls.some(c => c.action === 'confirm'), false);
});

test('扫码只由用户发起，审批后核对所有者，再建表，解除绑定需要确认', async t => {
    const sessionId = 'binding';
    const { page, dialog, calls, button, scan, image } = await settings(t, ({ action }, state) => {
        if (action === 'start') return waiting(sessionId);
        if (action === 'status') return { sessionId, phase: 'approval', permissionUrl, expiresAt: expiresAt() };
        if (action === 'retry') return { sessionId, phase: 'confirm', expiresAt: expiresAt(), ...owner };
        if (action === 'confirm') {
            state.url = url;
            return { sessionId, phase: 'connected' };
        }
        if (action === 'disconnect') {
            state.url = '';
            return { phase: 'disconnected' };
        }
        return { phase: 'error' };
    });
    assert.deepEqual(calls, []);
    assert.equal(await dialog.locator('#feishuAppId').isVisible(), false);
    await scan.click();
    await image.waitFor();
    assert.equal(await image.getAttribute('src'), qrCode);
    assert.match(await dialog.innerText(), /重装.*选择原.*应用/);
    assert.ok(await image.evaluate(el => el.naturalWidth > 0));
    await page.clock.fastForward(5000);
    const link = dialog.getByRole('link', { name: /权限|审批/ });
    await link.waitFor();
    assert.equal(await link.getAttribute('href'), permissionUrl);
    assert.equal(await image.isVisible(), false);
    await button('已审批，继续').click();
    await button('确认创建').waitFor();
    assert.match(await dialog.innerText(), /小助手同步/);
    assert.match(await dialog.innerText(), /排班 助手/);
    assert.match(await dialog.innerText(), /小 林/);
    assert.ok((await dialog.innerText()).includes(owner.ownerId));
    await page.setViewportSize({ width: 390, height: 700 });
    assert.ok(await dialog.locator('.settings-content:visible').evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.deepEqual(calls, [{ action: 'start' }, { action: 'status', sessionId }, { action: 'retry', sessionId }]);
    await button('确认创建').click();
    const open = dialog.getByRole('link', { name: '打开多维表格' });
    await open.waitFor();
    assert.equal(await open.getAttribute('href'), url);
    assert.equal(await dialog.getByRole('link', { name: '打开同步文件夹' }).isVisible(), false);
    assert.deepEqual(calls.at(-1), { action: 'confirm', sessionId });
    await button('解除绑定').click();
    assert.match(await dialog.innerText(), /不会删除飞书.*文档/);
    await button('取消').click();
    assert.equal(calls.length, 4);
    await button('解除绑定').click();
    await button('确认解除').click();
    await scan.waitFor();
    assert.deepEqual(calls.at(-1), { action: 'disconnect', url, bindingRevision: 'revision-1' });
    assert.equal(await open.isVisible(), false);
});

test('恢复确认遇到占用后保留操作，恢复完成仅展示可信的同步文件夹链接', async t => {
    let attempts = 0;
    const { dialog, button, calls, page } = await settings(t, ({ action }, state) => {
        const sessionId = 'restore';
        if (action === 'start') return { sessionId, phase: 'confirm', ...owner, restore: true, expiresAt: expiresAt() };
        if (!attempts++) return { status: 409, error: '请等待当前操作完成。' };
        state.url = url;
        state.folderUrl = 'https://feishu.cn/drive/folder/fldAssistant';
        return { sessionId, phase: 'connected' };
    }, { pendingConnection: true });
    await button('继续连接').click();
    await button('确认恢复').waitFor();
    assert.match(await dialog.innerText(), /小助手同步/);
    assert.doesNotMatch(await dialog.innerText(), /创建|转交/);
    await button('确认恢复').click();
    await dialog.getByText('请等待当前操作完成。').waitFor();
    await button('确认恢复').click();
    const folder = dialog.getByRole('link', { name: '打开同步文件夹' });
    assert.equal(await folder.getAttribute('href'), 'https://feishu.cn/drive/folder/fldAssistant');
    assert.equal(await folder.getAttribute('target'), '_blank');
    assert.deepEqual(calls.map(c => c.action), ['start', 'confirm', 'confirm']);
    await page.setViewportSize({ width: 390, height: 700 });
    assert.ok(await dialog.locator('.settings-content:visible').evaluate(el => el.scrollWidth <= el.clientWidth));
});

test('继续初始化与恢复分开显示，绑定后屏蔽非飞书文件夹链接', async t => {
    const { dialog, button } = await settings(t, ({ action }, state) => {
        const sessionId = 'partial';
        if (action === 'start') return { sessionId, phase: 'confirm', ...owner, resume: true, expiresAt: expiresAt() };
        state.url = url;
        state.folderUrl = 'https://example.feishu.cn.invalid/drive/folder/fldAssistant';
        return { sessionId, phase: 'connected' };
    }, { pendingConnection: true });
    await button('继续连接').click();
    await button('继续初始化').click();
    await dialog.getByRole('link', { name: '打开多维表格' }).waitFor();
    assert.equal(await dialog.getByRole('link', { name: '打开同步文件夹' }).isVisible(), false);
});

test('扫码已创建应用后核对断网，显示继续连接', async t => {
    const { button, scan } = await settings(t, () => ({
        phase: 'error', message: '无法连接飞书，请检查网络后重试。', pendingConnection: true
    }));
    await scan.click();
    await button('继续连接').waitFor();
    assert.equal(await button('重新扫码').isVisible(), false);
});

test('失效后清除二维码并停止轮询，重新扫码、切换分类和关闭都不沿用旧会话', async t => {
    let sequence = 0;
    const { page, button, scan, image, calls, requestFor } = await settings(t, ({ action, sessionId }) => {
        if (action === 'start') return waiting('scan-' + ++sequence);
        return { sessionId, phase: action === 'cancel' ? 'cancelled' : 'waiting' };
    });
    await scan.click();
    await image.waitFor();
    await page.clock.fastForward(65000);
    await button('重新扫码').waitFor();
    assert.equal(await image.isVisible(), false);
    const polls = () => calls.filter(c => c.action === 'status').length;
    const count = polls();
    await page.clock.fastForward(10000);
    assert.equal(polls(), count);
    await page.clock.setSystemTime(new Date());
    for (const [index, cancel] of ['取消', '连接设置', '关闭系统设置'].entries()) {
        await (index ? scan : button('重新扫码')).click();
        await image.waitFor();
        const cancelled = requestFor('cancel');
        await button(cancel).click();
        assert.deepEqual((await cancelled).postDataJSON(), { action: 'cancel', sessionId: 'scan-' + (index + 2) });
        if (cancel === '连接设置') await button('飞书').click();
        if (cancel === '关闭系统设置') await page.locator('#openSettings').click();
        await scan.waitFor();
        assert.equal(await image.isVisible(), false);
    }
});

test('审批可以继续或解除，手动配置草稿阻止扫码覆盖', async t => {
    const { dialog, button, calls, scan } = await settings(t, ({ action }, state) => {
        if (action === 'disconnect') {
            state.pendingConnection = false;
            return { phase: 'disconnected' };
        }
        return { sessionId: 'resume', phase: action === 'cancel' ? 'cancelled' : 'approval',
            permissionUrl: 'https://open.feishu.cn.example.invalid/app', expiresAt: expiresAt() };
    }, { pendingConnection: true });
    await button('继续连接').click();
    await button('已审批，继续').waitFor();
    assert.equal(await dialog.getByRole('link').count(), 0);
    await button('取消').click();
    await button('解除绑定').click();
    await button('确认解除').click();
    await scan.waitFor();
    assert.deepEqual(calls, [{ action: 'start' }, { action: 'cancel', sessionId: 'resume' },
        { action: 'disconnect', url: '', bindingRevision: 'revision-1' }]);
    await button('手动配置').click();
    await dialog.locator('#feishuAppId').fill('cli_draft');
    assert.equal(await scan.isDisabled(), true);
    await button('手动配置').click();
    assert.equal(await scan.isDisabled(), true);
    await button('手动配置').click();
    assert.equal(await dialog.locator('#feishuAppId').inputValue(), 'cli_draft');
    await dialog.locator('#feishuAppId').fill('');
    assert.equal(await scan.isEnabled(), true);
});

test('迟到的启动响应不会覆盖重开后的会话，拒绝远程二维码', async t => {
    const late = Promise.withResolvers();
    let seq = 0;
    const { page, dialog, scan, button, image, requestFor } = await settings(t, async ({ action, sessionId }) => {
        if (action === 'cancel') return { phase: 'cancelled', sessionId };
        if (++seq === 1) return late.promise;
        if (seq === 2) return waiting('new');
        return { ...waiting('bad'), qrCode: 'https://example.invalid/qr' };
    });
    const started = requestFor('start');
    await scan.click();
    await started;
    await page.keyboard.press('Escape');
    await page.locator('#openSettings').click();
    await scan.click();
    await image.waitFor();
    const cancelled = requestFor('cancel');
    late.resolve({ phase: 'confirm', sessionId: 'old', expiresAt: expiresAt(), ...owner });
    assert.deepEqual((await cancelled).postDataJSON(), { action: 'cancel', sessionId: 'old' });
    assert.equal(await button('确认创建').isVisible(), false);
    assert.equal(await image.isVisible(), true);
    await button('取消').click();
    await scan.click();
    await button('重新扫码').waitFor();
    assert.equal(await image.isVisible(), false);
    assert.doesNotMatch(await dialog.innerText(), /example.invalid|\u00b7/);
});

test('确认有效期结束可以继续连接，建表中关闭设置不取消或重复建表', async t => {
    const finish = Promise.withResolvers();
    const { page, button, calls, requestFor, dialog } = await settings(t, async ({ action }, state) => {
        const sessionId = 'bound';
        if (action === 'cancel') return { sessionId, phase: 'cancelled' };
        if (action === 'start') return { sessionId, phase: 'confirm', ...owner, expiresAt: expiresAt() };
        await finish.promise;
        state.url = url;
        return { sessionId, phase: 'connected' };
    }, { pendingConnection: true });
    await button('继续连接').click();
    await button('确认创建').waitFor();
    await page.clock.fastForward(65000);
    await button('继续连接').waitFor();
    assert.equal(await button('确认创建').isVisible(), false);
    await page.clock.setSystemTime(new Date());
    await button('继续连接').click();
    const confirmed = requestFor('confirm');
    await button('确认创建').click();
    await confirmed;
    await page.keyboard.press('Escape');
    await page.locator('#openSettings').click();
    assert.equal(await button('确认创建').isVisible(), false);
    finish.resolve();
    await dialog.getByRole('link', { name: '打开多维表格' }).waitFor();
    assert.deepEqual(calls.map(c => c.action), ['start', 'cancel', 'start', 'confirm']);
});

test('解除时另一窗口已更新绑定，刷新后保留新链接并提示冲突', async t => {
    const { button, dialog } = await settings(t, ({ action }, state) => {
        if (action === 'start') {
            state.url = url;
            return { sessionId: 'complete', phase: 'connected' };
        }
        state.url = 'https://example.feishu.cn/base/newBase?table=newTable';
        return { status: 409, error: '绑定\u00b7已更新' };
    });
    await button('扫码连接飞书').click();
    await button('解除绑定').click();
    await button('确认解除').click();
    await dialog.getByText('绑定 已更新').waitFor();
    assert.equal(await dialog.getByRole('link', { name: '打开多维表格' }).getAttribute('href'),
        'https://example.feishu.cn/base/newBase?table=newTable');
    assert.equal(await dialog.locator('#feishuSettingsStatus').getAttribute('data-state'), 'error');
});

test('其他任务占用时确认建表保留当前应用，可在释放后重新提交', async t => {
    let failed = false;
    const { button, dialog, calls } = await settings(t, ({ action }, state) => {
        const sessionId = 'review';
        if (action === 'start') return { sessionId, phase: 'confirm', ...owner, expiresAt: expiresAt() };
        if (!failed) {
            failed = true;
            return { status: 409, error: '请等待当前操作完成。' };
        }
        state.url = url;
        return { sessionId, phase: 'connected' };
    });
    await button('扫码连接飞书').click();
    await button('确认创建').click();
    await dialog.getByText('请等待当前操作完成。').waitFor();
    await button('确认创建').click();
    await dialog.getByRole('link', { name: '打开多维表格' }).waitFor();
    assert.deepEqual(calls.map(c => c.action), ['start', 'confirm', 'confirm']);
});

test('未完成的手动绑定可以继续初始化或解除，保存时只使用草稿对应的版本', async t => {
    const { page, dialog, button } = await settings(t, () => ({ phase: 'error' }), { canDisconnect: true });
    await button('解除绑定').click();
    await button('取消').click();
    await button('手动配置').click();
    assert.equal(await button('初始化同步').isEnabled(), true);
    assert.equal(await button('保存').isDisabled(), true);
    await dialog.locator('#feishuAppId').fill('cli_new');
    assert.equal(await button('解除绑定').isDisabled(), true);
    const patch = page.waitForRequest(r => r.method() === 'PATCH' && r.url() === origin + '/api/settings/feishu');
    await button('保存').click();
    assert.deepEqual((await patch).postDataJSON(), { appId: 'cli_new', expectedRevision: 'draft-1' });
});

test('关闭设置后完成建表不会补发取消请求', async t => {
    const finish = Promise.withResolvers();
    const { page, button, calls, requestFor, dialog } = await settings(t, async ({ action }, state) => {
        const sessionId = 'finishing';
        if (action === 'start') return { sessionId, phase: 'confirm', ...owner, expiresAt: expiresAt() };
        await finish.promise;
        state.url = url;
        return { sessionId, phase: 'connected' };
    });
    await button('扫码连接飞书').click();
    const confirmed = requestFor('confirm');
    await button('确认创建').click();
    await confirmed;
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    finish.resolve();
    await page.locator('#feishuConnect[data-phase="idle"]').waitFor({ state: 'attached' });
    await page.locator('#openSettings').click();
    await dialog.getByRole('link', { name: '打开多维表格' }).waitFor();
    assert.deepEqual(calls.map(c => c.action), ['start', 'confirm']);
});
