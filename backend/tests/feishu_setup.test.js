const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { CollectorServer } = require('../src/collector/server');
const { receiver } = require('../src/collector/live-archive/feishu');
const { setupApi } = require('./feishu-setup-fixture');
const { schedule } = require('./feishu-fixture');

async function fixture(t, suffix = '') {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-setup-'));
    const api = setupApi(suffix);
    const servers = [];
    t.after(async () => {
        for (const server of servers) await new Promise(resolve => server.stop(resolve));
        await fs.rm(dir, { recursive: true, force: true });
    });
    async function open() {
        const server = new CollectorServer({ port: 0, dataDir: path.join(dir, 'data'), settingsDir: dir,
            browserCollection: {}, feishuFetch: api.fetchImpl });
        servers.push(server);
        const { port } = await new Promise((resolve, reject) => server.start((e, info) => e ? reject(e) : resolve(info)));
        const origin = 'http://127.0.0.1:' + port;
        const post = async (body = {}, from = origin) => {
            const response = await fetch(origin + '/api/feishu/sync/setup', {
                method: 'POST', headers: { Origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
            });
            const data = await response.json();
            assert.doesNotMatch(JSON.stringify(data), /test-secret|test-token|private@example|123456789/);
            return { status: response.status, ...data };
        };
        const preview = async () => {
            const result = await post();
            assert.equal(result.status, 200, result.error);
            assert.equal(result.appName, '排班助手' + suffix);
            assert.equal(result.ownerId, api.ownerId);
            assert.match(result.ticket, /^[a-f0-9-]{36}$/);
            return { ticket: result.ticket };
        };
        return { server, post, preview };
    }
    const main = await open();
    const settings = main.server.settings;
    const other = { id: 'other', documentUrl: 'https://example.feishu.cn/docx/other', appToken: '', tableId: '' };
    await settings.patch({ appId: api.appId, appSecret: api.appSecret, resources: [other] });
    return { api, settings, other, open, dir, ...main };
}

test('两个新用户分别确认应用所有者并绑定自己的排班与大屏，保存普通链接和核对身份不建表', async t => {
    const a = await fixture(t);
    const b = await fixture(t, 'Second');
    for (const { api, server, other, post, settings, preview } of [a, b]) {
        assert.equal(await server.feishuSync.destination(), null);
        const proof = await preview();
        assert.equal(api.created, 0);
        assert.equal(api.requests.filter(([method]) => method === 'POST').length, 1);
        const result = await post(proof);
        assert.equal(result.status, 200, result.error);
        assert.equal(api.created, 1);
        assert.equal(api.imported, 0);
        assert.equal(api.owners.get(api.appToken), api.ownerId);
        assert.deepEqual(api.tables.map(t => t.table_id), [api.tableId]);
        assert.deepEqual(api.fields.map(f => [f.field_name, f.type]), [
            ['人员', 1], ['岗位', 3], ['日期', 5], ['附件', 17], ['店铺', 1], ['时段', 1],
            ['工时', 2], ['工作表', 1], ['单元格', 1], ['原始排班', 1], ['同步标识', 1]
        ]);
        assert.deepEqual(api.fields[1].property.options.map(v => v.name), ['主播', '中控', '场控', '原件']);
        const saved = await settings.read();
        assert.deepEqual(saved.resources[0], other);
        assert.equal(saved.resources.length, 2);
        const dest = await server.feishuSync.destination();
        assert.equal(dest.appToken, api.appToken);
        assert.equal(dest.tableId, api.tableId);
        const binding = await server.feishuSync.sheetBinding(dest.key, null);
        assert.equal(binding.ownerId, api.ownerId);
        assert.equal(binding.appId, api.appId);
        assert.equal((await receiver(settings, api.appId)).ownerId, api.ownerId);
        assert.equal(await server.feishuSync.preview(), null);
        assert.notEqual((await post(proof)).status, 200);
    }
    assert.notEqual((await a.server.feishuSync.view()).url, (await b.server.feishuSync.view()).url);
    assert.equal((await a.post()).configured, true);
    assert.equal(a.api.created, 1);
});

test('仅同源可初始化，禁止直接指定接收人，凭证缺权限、确认被篡改和所有者变化均拒绝建表', async t => {
    const { api, post, preview, settings } = await fixture(t);
    assert.equal((await post({}, 'https://unknown.example')).status, 403);
    assert.equal((await post({ ownerId: api.ownerId })).status, 400);
    assert.equal((await post({ ticket: '' })).status, 400);
    assert.equal(api.requests.length, 0);
    api.noPermission = true;
    assert.match((await post()).error, /application:application:self_manage/);
    api.noPermission = false;
    const proof = await preview();
    assert.equal((await post({ ...proof, ownerId: 'ou_other_person' })).status, 400);
    api.ownerId = 'ou_someone_else';
    assert.match((await post(proof)).error, /变|重新/);
    const changed = await preview();
    await settings.patch({ appId: 'cli_new_app' });
    assert.match((await post(changed)).error, /变|重新/);
    assert.equal(api.created, 0);
});

test('手动配置在预览和确认时都核对应用身份权限，缺少云盘权限不创建同步区', async t => {
    const { api, post, preview } = await fixture(t);
    api.scopes = [{ scope: 'bitable:app', token_types: ['tenant'] }];
    assert.match((await post()).error, /drive:drive/);
    api.scopes.push({ scope: 'drive:drive', token_types: ['tenant'] });
    const proof = await preview();
    api.scopes[0].token_types = ['user'];
    assert.match((await post(proof)).error, /bitable:app/);
    assert.equal(api.created, 0);
    assert.deepEqual(api.drive.writes, []);
});

test('转交失败重开只补未完成的步骤，不清理有数据的默认子表，不提前启用同步', async t => {
    const { api, post, preview, server, open } = await fixture(t);
    api.defaultRows.push({ fields: { 备注: '保留' } });
    api.failTransfer = true;
    assert.match((await post(await preview())).error, /权限/);
    assert.equal(await server.feishuSync.destination(), null);
    await assert.rejects(receiver(server.settings, api.appId), /接收/);
    api.failTransfer = false;
    const next = await open();
    const result = await next.post(await next.preview());
    assert.equal(result.status, 200, result.error);
    assert.equal(api.created, 1);
    assert.deepEqual(api.tables.map(t => t.table_id), ['defaultTable', api.tableId]);
    assert.equal((await server.feishuSync.destination()).tableId, api.tableId);
});

test('创建多维表格响应丢失后，重启仍提示先核对，避免重复建表', async t => {
    const { api, post, preview, open } = await fixture(t);
    api.uncertain = true;
    assert.match((await post(await preview())).error, /核对|确认|不确定/);
    const next = await open();
    assert.match((await next.post()).error, /核对|确认|不确定/);
    assert.equal(api.created, 1);
});

test('飞书返回 HTTP 200 内部错误时保留建表进度，重启后不重发', async t => {
    const { api, post, preview, open } = await fixture(t);
    api.createError = 1255003;
    const failure = await post(await preview());
    assert.match(failure.error, /核对|不确定/);
    api.createError = null;
    const next = await open();
    assert.match((await next.post()).error, /核对|不确定/);
    assert.equal(api.created, 1);
});

test('飞书明确拒绝创建时，补齐权限后可以重新核对并建表', async t => {
    const { api, post, preview, open } = await fixture(t);
    api.createError = 99991672;
    assert.match((await post(await preview())).error, /权限/);
    api.createError = null;
    const next = await open();
    assert.equal((await next.post(await next.preview())).configured, true);
    assert.equal(api.owners.get(api.appToken), api.ownerId);
});

test('已建排班表转给其他人后，业绩采集不上传原件、班次或导入原版电子表格', async t => {
    const { api, post, preview, server } = await fixture(t);
    assert.equal((await post(await preview())).configured, true);
    api.owners.set(api.appToken, 'ou_new_owner_not_confirmed');
    server.feishuSync.fromPerformance(schedule());
    await server.feishuSync.operation;
    assert.equal(api.writes.length, 0);
    assert.equal(api.imported, 0);
    assert.equal(api.files.size, 0);
    assert.equal(api.owners.get(api.appToken), 'ou_new_owner_not_confirmed');
    assert.match((await server.feishuSync.view()).message, /所有者/);
});

test('两个服务同时确认只建一份表，字段不完整不转交，已有账号不沿用到其他应用', async t => {
    const { api, post, preview, open, settings, server } = await fixture(t);
    const second = await open();
    const proofs = await Promise.all([preview(), second.preview()]);
    api.badFields = true;
    const results = await Promise.all([post(proofs[0]), second.post(proofs[1])]);
    assert.ok(results.every(r => r.status !== 200));
    assert.equal(api.created, 1);
    assert.equal(api.owners.size, 0);
    api.badFields = false;
    assert.equal((await post(await preview())).status, 200);
    const bound = await settings.read();
    await settings.patch({ appId: 'cli_different' });
    assert.equal(await server.feishuSync.destination(), null);
    assert.match((await post()).error, /绑定|应用/);
    assert.deepEqual((await settings.read()).resources, bound.resources);
    assert.equal(api.created, 1);
    await settings.patch({ appId: api.appId });
    assert.equal((await server.feishuSync.destination()).appToken, api.appToken);
});
