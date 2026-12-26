const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { CollectorServer } = require('../src/collector/server');
const { setupApi } = require('./feishu-setup-fixture');
const { shops } = require('../src/collector/qianchuan-browser/shop');
const { target } = require('../src/collector/feishu-setup');
const { receiver } = require('../src/collector/live-archive/feishu');

const endpoint = '/api/feishu/sync/connect';
const qrCode = 'data:image/svg+xml;base64,PHN2Zy8+';
const other = { id: 'other', documentUrl: 'https://example.feishu.cn/docx/other', appToken: '', tableId: '' };

async function fixture(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-scan-'));
    const api = setupApi();
    const controllers = [];
    const servers = [];
    const scans = [];
    const credentials = { appId: api.appId, appSecret: api.appSecret, openId: api.ownerId };
    t.after(async () => {
        for (const server of servers) await new Promise(resolve => server.stop(resolve));
        await fs.rm(dir, { recursive: true, force: true });
    });
    function register({ signal, onQRCodeReady, appId }) {
        const scan = Promise.withResolvers();
        scan.appId = appId;
        scans.push(scan);
        controllers.push(signal);
        signal.addEventListener('abort', () => scan.reject(signal.reason), { once: true });
        onQRCodeReady({ qrCode, expiresAt: Date.now() + 60000 });
        return scan.promise;
    }
    async function open(profile = dir) {
        const server = new CollectorServer({ port: 0, dataDir: path.join(profile, 'data'), settingsDir: profile,
            browserCollection: {}, feishuFetch: (...args) => api.fetchImpl(...args), registerFeishuApp: register });
        servers.push(server);
        const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
        const origin = 'http://127.0.0.1:' + port;
        async function request(body, route = endpoint, from = origin, method = body ? 'POST' : 'GET') {
            const response = await fetch(origin + route, { method,
                headers: { Origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const data = await response.json();
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.doesNotMatch(JSON.stringify(data), /test-secret|test-token|personal-token|refresh-private|personal-code|private@example|123456789|appSecret|device_code/);
            return { status: response.status, ...data };
        }
        const start = () => request({ action: 'start' });
        const action = (sessionId, action = 'status') => request({ action, sessionId });
        async function phase(sessionId, expected) {
            let state;
            for (let attempt = 0; attempt < 240; attempt++) {
                state = await action(sessionId);
                if (state.phase === expected) return state;
                if (!['waiting', 'checking'].includes(state.phase)) break;
                await delay(25);
            }
            assert.fail('期望 ' + expected + '，收到 ' + JSON.stringify(state));
        }
        async function scan() {
            const started = await start();
            assert.equal(started.status, 200, started.error);
            const state = started.phase === 'waiting' ? started : await phase(started.sessionId, 'waiting');
            assert.equal(state.qrCode, qrCode);
            assert.ok(state.expiresAt > Date.now());
            assert.match(state.sessionId, /^[a-f0-9-]{36}$/);
            return state.sessionId;
        }
        return { server, request, start, scan, action, phase };
    }
    const first = await open();
    return { api, dir, credentials, scans, controllers, open, settings: first.server.settings, ...first };
}

test('换到空白本地配置后，选择同一应用只恢复已登记的排班表，确认前不建文件', async t => {
    const { api, dir, credentials, scans, open, ...first } = await fixture(t);
    const id = await first.scan();
    scans[0].resolve(credentials);
    const offer = await first.phase(id, 'confirm');
    assert.equal(offer.restore, false);
    assert.equal(offer.personalDrive, true);
    assert.deepEqual(api.drive.writes, []);
    assert.deepEqual(api.personal.writes, []);
    assert.equal((await first.action(id, 'confirm')).phase, 'connected');
    const initial = await first.request(undefined, '/api/feishu/sync');
    assert.equal(initial.folderUrl, api.personal.workspace.folderUrl);
    assert.deepEqual(api.personal.writes, ['folder']);
    assert.equal(api.personal.files.get(api.appToken).parent_token, 'fldPersonal');
    assert.ok(!api.drive.files.has(api.appToken));
    assert.doesNotMatch([...api.drive.uploads.values()].join(''), /personal-token|refresh-private/);
    api.personal.add('bitable', 'userData', '直播间排班表', api.personal.root);
    api.personal.add('bitable', 'copy', '直播间排班表');
    api.requests.length = 0;
    const writes = api.drive.writes.length;
    const next = await open(path.join(dir, 'reinstalled'));
    const second = await next.scan();
    scans[1].resolve(credentials);
    assert.equal((await next.phase(second, 'confirm')).restore, true);
    assert.equal((await next.action(second, 'confirm')).phase, 'connected');
    const restored = await next.request(undefined, '/api/feishu/sync');
    assert.equal(restored.url, initial.url);
    assert.equal(restored.folderUrl, initial.folderUrl);
    assert.equal(api.driveScans, 2);
    assert.equal(api.created, 1);
    assert.equal(api.drive.writes.length, writes);
    assert.ok(api.requests.every(([method, url]) => !/userData|copy/.test(url) &&
        (method === 'GET' || /\/auth\/|\/metas\/batch_query/.test(url))));
});

function seedRoster(api) {
    api.seedFolder();
    api.personal.add('bitable', api.appToken, '直播间排班表').url = 'https://example.feishu.cn/base/sampleBase';
    api.owners.set(api.appToken, api.ownerId);
    api.tables.push({ name: '直播间排班表', table_id: api.tableId });
    const columns = { 人员: 1, 岗位: 3, 日期: 5, 附件: 17, 店铺: 1, 时段: 1, 工时: 2, 工作表: 1, 单元格: 1, 原始排班: 1, 同步标识: 1 };
    api.fields = Object.entries(columns).map(([field_name, type]) => ({ field_name, type }));
}

test('设置页只用个人身份测试已绑定的云盘排班表，其他子表和手动凭证仍用应用身份', async t => {
    const { api, credentials, scans, scan, phase, action, request } = await fixture(t);
    const id = await scan();
    scans[0].resolve(credentials);
    await phase(id, 'confirm');
    assert.equal((await action(id, 'confirm')).phase, 'connected');
    const { url } = await request(undefined, '/api/feishu/sync');
    const fetchImpl = api.fetchImpl;
    const reads = [];
    api.fetchImpl = (url, options) => {
        if (options.body?.get?.('grant_type') === 'client_credentials') {
            return Response.json({ code: 0, access_token: 'test-token' });
        }
        if (new URL(url).pathname.endsWith('/records/search')) {
            reads.push(options.headers.Authorization);
            return Response.json({ code: 0, data: { items: [{ fields: { test: 'private@example' } }] } });
        }
        return fetchImpl(url, options);
    };
    const testDraft = draft => request({ appId: api.appId, documentUrl: url, ...draft }, '/api/settings/feishu/test');
    for (const draft of [{}, { tableId: 'manualTable' }, { appSecret: 'manual-secret' }]) {
        const result = await testDraft(draft);
        assert.equal(result.ok, true, result.message);
    }
    assert.deepEqual(reads, ['Bearer personal-token', 'Bearer test-token', 'Bearer test-token']);
    api.driveOwner = 'ou_other_owner';
    const changed = await testDraft({});
    assert.equal(changed.ok, false);
    assert.match(changed.message, /授权人|所有者/);
    assert.equal(reads.length, 3);
});

test('首次扫码按本人云盘目录和排班字段关联已有表，保留其余子表，缺失时只补排班子表', async t => {
    for (const existing of [true, false]) {
        const { api, credentials, scans, scan, phase, action, server } = await fixture(t);
        seedRoster(api);
        if (!existing) api.tables.pop();
        const id = await scan();
        scans[0].resolve(credentials);
        const offer = await phase(id, 'confirm');
        assert.equal(offer.restore, existing);
        assert.equal(offer.existingFolder, true);
        assert.equal(offer.existingBase, true);
        assert.deepEqual(api.drive.writes, []);
        assert.equal(api.tables.length, existing ? 2 : 1);
        const result = await action(id, 'confirm');
        assert.equal(result.phase, 'connected', result.message);
        assert.equal(api.created, 0);
        assert.equal(api.tables.length, 2);
        assert.equal(api.tables[0].table_id, 'defaultTable');
        assert.equal(api.requests.filter(([method, route]) => method === 'POST' && route.endsWith('/tables')).length, existing ? 0 : 1);
        assert.equal((await server.feishuSync.destination()).tableId, api.tableId);
        assert.deepEqual(api.personal.writes, []);
        assert.equal(api.restricted.size, 0);
    }
});

test('已有排班多维表补建子表后核验失败，重试沿用原子表并保留共享设置', async t => {
    const { api, credentials, scans, scan, phase, action, start, server } = await fixture(t);
    seedRoster(api);
    api.tables.pop();
    const first = await scan();
    scans[0].resolve(credentials);
    await phase(first, 'confirm');
    api.badFields = true;
    assert.match((await action(first, 'confirm')).message, /字段/);
    assert.equal(api.tables.length, 2);
    api.badFields = false;
    const next = (await start()).sessionId;
    assert.equal((await phase(next, 'confirm')).resume, true);
    const result = await action(next, 'confirm');
    assert.equal(result.phase, 'connected', result.message);
    assert.equal((await server.feishuSync.destination()).tableId, api.tableId);
    assert.equal(api.created, 0);
    assert.equal(api.requests.filter(([method, route]) => method === 'POST' && route.endsWith('/tables')).length, 1);
    assert.equal(api.tables[0].table_id, 'defaultTable');
    assert.equal(api.restricted.size, 0);
});

test('个人云盘授权不符、文件夹重名、表结构不符时不创建也不接管', async t => {
    const { api, credentials, scans, scan, phase, start } = await fixture(t);
    api.driveOwner = 'ou_someone_else';
    const id = await scan();
    scans[0].resolve(credentials);
    assert.match((await phase(id, 'error')).message, /一致|所有者/);
    api.driveOwner = api.ownerId;
    seedRoster(api);
    api.personal.add('folder', 'conflict', '小助手同步', api.personal.root);
    assert.match((await phase((await start()).sessionId, 'error')).message, /重复|同名/);
    api.personal.files.delete('conflict');
    api.badFields = true;
    assert.match((await phase((await start()).sessionId, 'error')).message, /字段/);
    assert.equal(api.created, 0);
    assert.deepEqual(api.drive.writes, []);
    assert.deepEqual(api.personal.writes, []);
});

test('确认前已有目录新出现排班表时要求重新核对，不重复创建', async t => {
    const { api, credentials, scans, scan, action, phase } = await fixture(t);
    api.seedFolder();
    const id = await scan();
    scans[0].resolve(credentials);
    const offer = await phase(id, 'confirm');
    assert.equal(offer.existingFolder, true);
    assert.equal(offer.existingBase, false);
    seedRoster(api);
    assert.equal((await action(id, 'confirm')).phase, 'error');
    assert.equal(api.created, 0);
    assert.deepEqual(api.drive.writes, []);
});

test('仅本机凭证丢失时扫码锁定原应用，不接受其他应用，恢复后保留已有同步记录', async t => {
    const { api, dir, credentials, scans, open, ...first } = await fixture(t);
    const id = await first.scan();
    scans[0].resolve(credentials);
    await first.phase(id, 'confirm');
    assert.equal((await first.action(id, 'confirm')).phase, 'connected');
    const { schedule } = require('./feishu-fixture');
    first.server.feishuSync.fromPerformance(schedule());
    await first.server.feishuSync.operation;
    const initial = await first.server.feishuSync.view();
    assert.equal(initial.state, 'completed', initial.message);
    assert.equal(api.personal.files.get('native1').parent_token, 'fldPersonal');
    assert.equal(api.driveScans, 1);
    const earlier = await fs.readFile(first.server.feishuSync.binding, 'utf8');
    await first.settings.patch({ appSecret: '' });
    const next = await open(dir);
    assert.equal((await next.server.feishuSync.view()).canRestore, true);
    const wrong = await next.scan();
    assert.equal(scans[1].appId, api.appId);
    scans[1].resolve({ ...credentials, appId: 'cli_other' });
    assert.match((await next.phase(wrong, 'error')).message, /原应用/);
    assert.equal((await next.server.settings.registration()).pending, undefined);
    const second = await next.scan();
    scans[2].resolve(credentials);
    assert.equal((await next.phase(second, 'confirm')).restore, true);
    assert.equal((await next.action(second, 'confirm')).phase, 'connected');
    assert.equal(await fs.readFile(next.server.feishuSync.binding, 'utf8'), earlier);
    assert.deepEqual((await next.server.feishuSync.view()).last, initial.last);
    assert.equal((await next.server.settings.read()).resources.length, 1);
    assert.equal(api.created, 1);
    assert.equal(api.imported, 1);
});

test('恢复确认期间原表被移出专用文件夹，禁止重新建表或接受同名替身', async t => {
    const { api, dir, credentials, scans, open, ...first } = await fixture(t);
    const id = await first.scan();
    scans[0].resolve(credentials);
    await first.phase(id, 'confirm');
    assert.equal((await first.action(id, 'confirm')).phase, 'connected');
    const next = await open(path.join(dir, 'new-session'));
    const second = await next.scan();
    scans[1].resolve(credentials);
    assert.equal((await next.phase(second, 'confirm')).restore, true);
    api.personal.files.get(api.appToken).parent_token = api.personal.root;
    api.personal.add('bitable', 'replacement', '直播间排班表');
    const result = await next.action(second, 'confirm');
    assert.equal(result.phase, 'error');
    assert.match(result.message, /文件夹|同步区/);
    assert.equal(api.created, 1);
    assert.equal(await next.server.feishuSync.destination(), null);
});

test('只允许同源开始，二维码取消和过期后旧会话不能提交或恢复', async t => {
    const { start, request, scan, action, scans, controllers, settings, api, server, phase } = await fixture(t);
    assert.equal((await request({ action: 'start' }, endpoint, 'https://example.com')).status, 403);
    assert.equal((await request()).status, 405);
    assert.equal((await request({ action: 'start' }, endpoint + '?foo=1')).status, 400);
    assert.equal((await request({ action: 'start', ownerId: api.ownerId })).status, 400);
    assert.equal(scans.length, 0);
    const id = await scan();
    assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' });
    assert.equal((await start()).status, 409);
    assert.notEqual((await action('other')).status, 200);
    assert.notEqual((await action(id, 'confirm')).status, 200);
    assert.equal((await action(id, 'cancel')).phase, 'cancelled');
    server.reserveUpdate()();
    assert.equal(controllers[0].aborted, true);
    assert.equal((await settings.read()).hasAppSecret, false);
    const second = await scan();
    assert.notEqual((await action(id, 'cancel')).status, 200);
    scans[1].reject(Object.assign(new Error('test-secret'), { code: 'expired_token' }));
    await phase(second, 'expired');
    const third = await scan();
    scans[2].reject(Object.assign(new Error('test-secret'), { code: 'access_denied' }));
    assert.match((await phase(third, 'error')).message, /拒绝|取消|授权/);
    assert.equal(api.requests.length, 0);
    const last = await scan();
    assert.ok(last);
    await server.feishuSync.shutdown();
    assert.equal(controllers[3].aborted, true);
});

test('扫码核对所有者后确认一次，凭证不回显，重启保留新连接，手动链接不被覆盖', async t => {
    const { api, server, request, scan, action, phase, scans, credentials, open, settings, dir } = await fixture(t);
    await settings.patch({ appId: 'cli_manual', resources: [other] });
    const draft = await request(undefined, '/api/settings/feishu');
    assert.match(draft.bindingRevision, /^[a-f0-9-]{36}$/);
    const id = await scan();
    scans[0].resolve(credentials);
    const offer = await phase(id, 'confirm');
    assert.equal(offer.ownerId, api.ownerId);
    assert.equal(offer.appName, '排班助手');
    assert.ok(!offer.qrCode && offer.expiresAt > Date.now());
    assert.equal(api.created, 0);
    assert.equal((await settings.read()).appId, 'cli_manual');
    assert.equal((await request(undefined, '/api/feishu/sync')).pendingConnection, true);
    if (process.platform === 'win32') assert.doesNotMatch(await fs.readFile(settings.file, 'utf8'), /test-secret/);
    const results = await Promise.all([action(id, 'confirm'), action(id, 'confirm')]);
    assert.equal(results.filter(r => r.phase === 'connected').length, 1, JSON.stringify(results));
    assert.equal(api.created, 1);
    assert.equal(api.owners.get(api.appToken), api.ownerId);
    assert.equal((await settings.read()).appId, api.appId);
    assert.deepEqual((await settings.read()).resources[0], other);
    assert.equal((await settings.connectionConfig({})).appSecret, api.appSecret);
    const next = await open();
    const status = await next.request(undefined, '/api/feishu/sync');
    assert.match(status.url, /sampleBase\?table=sampleTable$/);
    assert.equal(status.pendingConnection, false);
    const stale = await request({ expectedRevision: draft.bindingRevision, appId: 'cli_stale' }, '/api/settings/feishu', undefined, 'PATCH');
    assert.equal(stale.status, 409);
    assert.equal((await settings.read()).appId, api.appId);
    assert.equal((await receiver(next.server.settings, api.appId)).ownerId, api.ownerId);
    assert.notEqual((await next.start()).status, 200);
    assert.equal(scans.length, 1);
    const disconnect = { action: 'disconnect', url: status.url, bindingRevision: status.bindingRevision };
    assert.equal((await request({ ...disconnect, url: status.url + 'wrong' })).status, 409);
    const attempts = api.requests.length;
    await fs.mkdir(path.join(dir, 'live-archive'), { recursive: true });
    const shop = path.join(dir, 'live-archive', shops[0] + '.json');
    await fs.writeFile(shop, JSON.stringify({ appId: api.appId, ownerId: api.ownerId, ready: true }));
    assert.equal((await request(disconnect)).phase, 'disconnected');
    assert.equal(await server.feishuSync.destination(), null);
    await assert.rejects(fs.stat(shop), { code: 'ENOENT' });
    assert.equal((await settings.read()).hasAppSecret, false);
    assert.deepEqual((await settings.read()).resources, [other]);
    assert.equal(api.requests.length, attempts);
    assert.equal((await next.request(disconnect)).status, 409);
});

test('两次审批都没有表链接，旧窗口仍不可解除另一次扫码，清除暂存不影响原手动凭证', async t => {
    const { api, settings, scans, credentials, scan, phase, action, request, open } = await fixture(t);
    await settings.patch({ appId: 'cli_keep', appSecret: 'manual-secret' });
    api.noPermission = true;
    const stale = await open();
    async function waitForApproval(index) {
        const id = await scan();
        scans[index].resolve(credentials);
        await phase(id, 'approval');
        await action(id, 'cancel');
        const { bindingRevision, url } = await request(undefined, '/api/feishu/sync');
        assert.equal(url, '');
        return { action: 'disconnect', url, bindingRevision };
    }
    const initial = await waitForApproval(0);
    assert.equal((await request(initial)).phase, 'disconnected');
    const current = await waitForApproval(1);
    assert.notEqual(initial.bindingRevision, current.bindingRevision);
    assert.equal((await stale.request(initial)).status, 409);
    assert.equal((await request(undefined, '/api/feishu/sync')).pendingConnection, true);
    assert.equal((await request(current)).phase, 'disconnected');
    assert.equal((await settings.connectionConfig({})).appSecret, 'manual-secret');
    assert.equal(api.created, 0);
});

for (const change of ['手动更换密钥', '仅更换应用']) {
    test('扫码建表后' + change + '，解绑不会清掉手动密钥或将扫码密钥留给其他应用', async t => {
        const { api, scan, scans, credentials, settings, request, phase, action } = await fixture(t);
        const id = await scan();
        scans[0].resolve(credentials);
        await phase(id, 'confirm');
        assert.equal((await action(id, 'confirm')).phase, 'connected');
        const manual = change === '手动更换密钥';
        await settings.patch(manual ? { appSecret: 'manually-set' } : { appId: 'cli_manual' });
        assert.equal((await settings.read()).hasAppSecret, manual);
        const { url, bindingRevision, canDisconnect } = await request(undefined, '/api/feishu/sync');
        assert.ok(canDisconnect);
        assert.equal((await request({ action: 'disconnect', url, bindingRevision })).phase, 'disconnected');
        const config = await settings.connectionConfig({});
        assert.equal(config.appSecret, manual ? 'manually-set' : '');
        assert.equal(config.appId, manual ? api.appId : 'cli_manual');
        assert.equal((await settings.read()).resources.length, 0);
    });
}

test('管理员审批可在重启后继续，权限不足只重试同一个应用，限制分享失败不重复建表', async t => {
    const { api, action, scan, phase, scans, credentials, open } = await fixture(t);
    api.noPermission = true;
    const id = await scan();
    scans[0].resolve(credentials);
    const approval = await phase(id, 'approval');
    assert.match(approval.permissionUrl, /^https:\/\/open\.feishu\.cn\/app\/cli_example\//);
    assert.equal(api.created, 0);
    await action(id, 'cancel');
    const next = await open();
    const resumed = await next.start();
    assert.ok(resumed.sessionId);
    await next.phase(resumed.sessionId, 'approval');
    api.noPermission = false;
    await next.action(resumed.sessionId, 'retry');
    await next.phase(resumed.sessionId, 'confirm');
    api.failRestrict = true;
    assert.equal((await next.action(resumed.sessionId, 'confirm')).phase, 'approval');
    api.failRestrict = false;
    await next.action(resumed.sessionId, 'retry');
    await next.phase(resumed.sessionId, 'confirm');
    assert.equal((await next.action(resumed.sessionId, 'confirm')).phase, 'connected');
    assert.equal(api.created, 1);
    assert.equal(scans.length, 1);
});

test('用户缺少电子表格权限时不发云盘二维码，确认前撤回应用权限也不建表，重试仍用原应用', async t => {
    const { api, action, scan, phase, scans, credentials } = await fixture(t);
    const id = await scan();
    api.scopes = [{ scope: 'bitable:app', token_types: ['user'] }, { scope: 'bitable:app', token_types: ['user'] },
        { scope: 'offline_access', token_types: ['user'] }, { scope: 'drive:drive', token_types: ['user'] },
        { scope: 'drive:drive', token_types: ['tenant'] }];
    scans[0].resolve({ ...credentials, openId: '' });
    assert.match((await phase(id, 'approval')).message, /bitable:app/);
    api.scopes[0].token_types = ['tenant'];
    await action(id, 'retry');
    assert.match((await phase(id, 'approval')).message, /用户身份 sheets:spreadsheet/);
    assert.equal(api.driveScans, 0);
    api.scopes.unshift({ scope: 'sheets:spreadsheet', token_types: ['user'] });
    await action(id, 'retry');
    await phase(id, 'confirm');
    api.scopes.pop();
    assert.match((await action(id, 'confirm')).message, /drive:drive/);
    assert.equal(api.created, 0);
    api.scopes.push({ scope: 'drive:drive' });
    await action(id, 'retry');
    await phase(id, 'confirm');
    assert.equal((await action(id, 'confirm')).phase, 'connected');
    assert.equal(api.created, 1);
    assert.equal(scans.length, 1);
});

test('手机已同意但初次核对断网，提示继续连接，过期确认不可建表', async t => {
    const { api, action, scan, phase, scans, credentials, server, start } = await fixture(t);
    const id = await scan();
    const fetchImpl = api.fetchImpl;
    api.fetchImpl = () => { throw new Error('test-secret'); };
    scans[0].resolve(credentials);
    assert.equal((await phase(id, 'error')).pendingConnection, true);
    api.fetchImpl = fetchImpl;
    const resumed = await start();
    await phase(resumed.sessionId, 'confirm');
    server.feishuSync.connect.current.view.expiresAt = Date.now() - 1;
    assert.equal((await action(resumed.sessionId, 'confirm')).phase, 'expired');
    assert.equal(api.created, 0);
    assert.equal(scans.length, 1);
});

test('手机已同意后在身份核对期间关闭窗口，重开可继续原应用且没有创建表格', async t => {
    const { api, action, scan, scans, credentials, settings, request, open } = await fixture(t);
    const firstRequest = Promise.withResolvers();
    const fetchImpl = api.fetchImpl;
    api.fetchImpl = async (url, { signal }) => {
        firstRequest.resolve();
        await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    };
    const id = await scan();
    scans[0].resolve(credentials);
    await firstRequest.promise;
    assert.equal((await action(id, 'cancel')).phase, 'cancelled');
    assert.equal((await request(undefined, '/api/feishu/sync')).pendingConnection, true);
    assert.equal((await settings.read()).hasAppSecret, false);
    api.fetchImpl = fetchImpl;
    const next = await open();
    const resumed = await next.start();
    await next.phase(resumed.sessionId, 'confirm');
    assert.equal(scans.length, 1);
    assert.equal(api.created, 0);
});

test('扫码人不符、二次核对换人或另一窗口更换配置都不会误建表', async t => {
    const { api, action, scan, phase, scans, credentials, request, settings } = await fixture(t);
    const wrong = await scan();
    scans[0].resolve({ ...credentials, openId: 'ou_different_user' });
    assert.match((await phase(wrong, 'error')).message, /一致|所有者|扫码人/);
    assert.equal((await request(undefined, '/api/feishu/sync')).pendingConnection, false);
    const changed = await scan();
    await settings.patch({ appId: 'cli_manual' });
    scans[1].resolve(credentials);
    assert.match((await phase(changed, 'error')).message, /变|重新/);
    assert.equal((await settings.read()).appId, 'cli_manual');
    const id = await scan();
    scans[2].resolve(credentials);
    await phase(id, 'confirm');
    api.ownerId = 'ou_different_user';
    assert.equal((await action(id, 'confirm')).phase, 'error');
    assert.equal(api.created, 0);
    assert.equal((await settings.read()).appId, 'cli_manual');
});

test('旧单表、旧双表及店铺绑定仅清理本地关联，保留其他手动链接与本地原件', async t => {
    const { dir, api, settings, request, server } = await fixture(t);
    const resource = { id: 'old', appToken: api.appToken, tableId: api.tableId, documentUrl: 'https://example.feishu.cn/base/' + api.appToken };
    await settings.patch({ appId: api.appId, appSecret: api.appSecret, resources: [resource, other, { ...resource, id: 'ai-data-roster' }] });
    const { key } = target(await settings.read(), resource);
    const sync = server.feishuSync;
    const folder = path.join(dir, 'live-archive');
    await fs.mkdir(folder);
    const files = [sync.binding, sync.file, sync.setup.file, path.join(folder, shops[0] + '.json'), path.join(folder, 'task.json')];
    for (const file of files) await fs.writeFile(file, JSON.stringify({ appId: api.appId, ownerId: api.ownerId, key }));
    await fs.mkdir(sync.cache);
    const source = path.join(sync.cache, '排班原件.xlsx');
    await fs.writeFile(source, 'roster');
    const status = await request(undefined, '/api/feishu/sync');
    assert.equal(status.url, '');
    assert.equal(status.pendingConnection, false);
    for (const file of files) await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    assert.equal(await fs.readFile(source, 'utf8'), 'roster');
    assert.deepEqual((await settings.read()).resources, [other]);
    assert.equal((await settings.connectionConfig({})).appSecret, api.appSecret);
    assert.equal(api.requests.length, 0);
    await assert.rejects(receiver(settings, api.appId), /接收/);
    assert.equal((await request({ action: 'start' }, '/api/feishu/sync/start')).status, 400);
    assert.equal((await request({}, '/api/feishu/sync/start')).status, 400);
});

test('旧店铺绑定单独遗留时也会失效，不删除已保存的手动应用和场次', async t => {
    const { api, dir, settings, request } = await fixture(t);
    await settings.patch({ appId: api.appId, resources: [other] });
    const folder = path.join(dir, 'live-archive');
    await fs.mkdir(path.join(folder, 'rooms'), { recursive: true });
    const shop = path.join(folder, shops[1] + '.json');
    const room = path.join(folder, 'rooms', 'sample.json');
    await fs.writeFile(room, '{}');
    await fs.writeFile(shop, JSON.stringify({ appId: api.appId, ownerId: api.ownerId }));
    await request(undefined, '/api/feishu/live');
    await assert.rejects(fs.stat(shop), { code: 'ENOENT' });
    assert.equal((await settings.read()).appId, api.appId);
    assert.equal(await fs.readFile(room, 'utf8'), '{}');
});
