const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const { fakeDrive } = require('./feishu-drive-fixture');
const { inspectWorkspace, createWorkspace, openWorkspace, validWorkspace, sealPending, verifyPending } =
    require('../src/collector/feishu-workspace');

const owner = { appId: 'cli_example', ownerId: 'ou_example_personal_owner' };
const roster = { appToken: 'bascnA', url: 'https://example.feishu.cn/base/bascnA', tableId: 'tblA' };
const sheet = { sheetToken: 'shtA', url: 'https://example.feishu.cn/sheets/shtA', tabIds: ['tab1'],
    hash: createHash('sha256').update('test').digest('hex') };

function fixture(bound = false, options = {}) {
    const drive = fakeDrive({ ...owner, appSecret: 'test-secret', roster: bound ? roster : undefined, ...options });
    const api = {
        sign: drive.sign,
        async request(path, body, binary, method = body ? 'POST' : 'GET') {
            if (path.endsWith('/metas/batch_query')) return { data: {
                metas: body.request_docs.map(doc => ({ ...doc, owner_id: drive.changedOwner || owner.ownerId }))
            } };
            const response = await drive.handle('https://open.feishu.cn/open-apis' + path, {
                method, body: body instanceof FormData ? body : JSON.stringify(body)
            });
            assert.ok(response?.ok, path);
            return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
        }
    };
    const binding = { ...owner, workspace: drive.workspace };
    return { drive, api, binding, open: () => openWorkspace(api, binding) };
}

function personalFixture() {
    const { api: registry, drive } = fixture();
    const { api, drive: personal } = fixture(false, { root: 'nodPersonalRoot', appId: owner.ownerId });
    const workspace = { ...personal.workspace, personalRoot: personal.root };
    Object.assign(api, { registry, personalRoot: personal.root, ownerId: owner.ownerId });
    personal.add('folder', workspace.folderToken, '小助手同步', personal.root).url = workspace.folderUrl;
    const marker = drive.seed('workspace', workspace);
    return { api, drive, personal, marker, open: () => openWorkspace(api, { ...owner, workspace }) };
}

test('个人云盘目录丢失全部登记后仅供重新确认，普通同步不能继续或写入孤立登记', async () => {
    const { api, drive, personal, marker, open } = personalFixture();
    const space = await open();
    personal.add('bitable', 'basShop', '店铺一-直播大屏');
    drive.files.delete(marker);
    assert.equal((await inspectWorkspace(api, owner)).unregistered, true);
    await assert.rejects(open(), /登记/);
    await assert.rejects(space.beforeImport(), /登记/);
    await assert.rejects(space.saveShop('店铺一', { appToken: 'basShop', url: 'https://example.feishu.cn/base/basShop',
        tables: { data: 'a', product: 'b' } }), /登记/);
    drive.seed('workspace', space.workspace);
    await assert.rejects(space.beforeImport(), /登记/);
    assert.deepEqual(drive.writes, []);
});

test('未登记的原版电子表格只能通过原件链接区分同名版本，不能选中其他名称的备份', async () => {
    const { personal, open } = personalFixture();
    const space = await open();
    personal.add('sheet', sheet.sheetToken, '个人备份').url = sheet.url;
    personal.add('sheet', 'shtB', '直播间排班表').url = 'https://example.feishu.cn/sheets/shtB';
    assert.equal(await space.getSheet(undefined, sheet.url), null);
    personal.files.get(sheet.sheetToken).name = '直播间排班表';
    assert.equal((await space.getSheet(undefined, sheet.url)).sheetToken, sheet.sheetToken);
    await assert.rejects(space.getSheet(), /重复/);
});

test('仅应用根目录可建立指定的同步区，恢复时只读已登记文件，重命名不改变归属', async () => {
    const { drive, api, open } = fixture();
    drive.add('bitable', 'foreign', '直播间排班表', drive.root);
    drive.add('file', 'unrelated', '我的文件.json', drive.root);
    assert.equal(await inspectWorkspace(api, owner), null);
    assert.deepEqual(drive.writes, []);
    const space = await createWorkspace(api, owner);
    assert.deepEqual(space.workspace, drive.workspace);
    assert.deepEqual(drive.writes, ['folder', 'share', 'w-assistant-v1-workspace.json']);
    assert.equal(await space.getRoster(), null);
    drive.add('bitable', roster.appToken, '直播间排班表');
    await space.saveRoster(roster);
    const count = drive.writes.length;
    drive.files.get(roster.appToken).name = '排班归档';
    drive.files.get(drive.workspace.folderToken).name = '改名了';
    drive.add('bitable', 'sameName', '直播间排班表');
    assert.deepEqual(await (await open()).getRoster(), roster);
    assert.ok(!drive.downloads.includes('unrelated'));
    assert.equal(drive.writes.length, count);
});

test('未登记的同名文件夹、残缺索引或重复索引禁止接管与重复创建', async () => {
    const { drive, api } = fixture();
    drive.add('folder', 'existing', '小助手同步', drive.root);
    await assert.rejects(inspectWorkspace(api, owner), /同步/);
    await assert.rejects(createWorkspace(api, owner), /同步/);
    drive.files.clear();
    drive.seed('roster', roster);
    await assert.rejects(inspectWorkspace(api, owner), /同步/);
    drive.seed('workspace', drive.workspace);
    drive.seed('workspace', drive.workspace);
    await assert.rejects(inspectWorkspace(api, owner), /同步/);
    assert.deepEqual(drive.writes, []);
});

test('同名、分页、快捷方式、移出目录、改签名和换接收人不会把写入指向其他表', async () => {
    const { drive, api, open } = fixture(true);
    drive.pageSize = 1;
    drive.add('bitable', 'copy', '直播间排班表');
    const base = drive.files.get(roster.appToken);
    drive.files.delete(roster.appToken);
    drive.files.set(roster.appToken, base);
    assert.deepEqual(await (await open()).getRoster(), roster);
    base.parent_token = drive.root;
    await assert.rejects((await open()).getRoster(), /文件夹|同步区/);
    base.parent_token = drive.workspace.folderToken;
    base.type = 'shortcut';
    await assert.rejects((await open()).getRoster(), /文件夹|同步区/);
    await assert.rejects(inspectWorkspace(api, { ...owner, ownerId: 'ou_another_owner' }), /同步/);
    base.type = 'bitable';
    drive.uploads.set('boxProof2', drive.uploads.get('boxProof2').replaceAll('bascnA', 'copy'));
    await assert.rejects((await open()).getRoster(), /同步/);
    await assert.rejects(inspectWorkspace({ ...api, sign: () => 'bad' }, owner), /同步/);
    assert.deepEqual(drive.writes, []);
});

test('不同店铺独立登记，电子表格仅在重新导入时新增登记', async () => {
    const { open, drive } = fixture(true);
    const space = await open();
    const shop = { appToken: 'basShop', url: 'https://example.feishu.cn/base/basShop', tables: { data: 'a', product: 'b' } };
    assert.equal(await space.getShop('店铺一'), null);
    drive.add('bitable', 'basShop', '店铺一-直播大屏');
    await space.saveShop('店铺一', { ...shop, unneeded: 'private' });
    assert.deepEqual(await (await open()).getShop('店铺一'), shop);
    assert.equal(await (await open()).getShop('店铺二'), null);
    assert.equal(await space.getSheet(), null);
    drive.add('sheet', sheet.sheetToken, '直播间排班表');
    await space.saveSheet(sheet);
    await space.saveSheet(sheet);
    assert.deepEqual(await (await open()).getSheet(), sheet);
    const next = { ...sheet, sheetToken: 'shtB', url: 'https://example.feishu.cn/sheets/shtB' };
    drive.add('sheet', next.sheetToken, '直播间排班表');
    await space.saveSheet(next);
    assert.deepEqual(await (await open()).getSheet(), next);
    assert.equal(drive.writes.length, 3);
    assert.ok(![...drive.uploads.values()].join('').includes('private'));
});

test('不能通过手改本地文件、链接或未完成的创建记录接管其他表格', async () => {
    const { drive, api, binding } = fixture(true);
    const { folderToken } = drive.workspace;
    const pending = sealPending(api.sign, { ...binding, appToken: 'foo' });
    assert.ok(verifyPending(api.sign, pending));
    assert.ok(!verifyPending(api.sign, { ...pending, appToken: 'other' }));
    assert.ok(validWorkspace({ folderToken, folderUrl: 'https://feishu.cn/drive/folder/' + folderToken }));
    for (const url of ['https://feishu.cn.evil.org', 'http://abc.feishu.cn', 'https://name@abc.feishu.cn']) {
        assert.ok(!validWorkspace({ folderToken, folderUrl: url + '/drive/folder/' + folderToken }));
    }
    await assert.rejects(openWorkspace(api, owner), /同步/);
    await assert.rejects(openWorkspace(api, { ...owner, workspace: { folderToken: 'other', folderUrl:
        'https://example.feishu.cn/drive/folder/other' } }), /同步/);
    assert.deepEqual(drive.writes, []);
});

test('每批写入时复查目录、登记和所有者，任一被调换都停止', async () => {
    for (const change of ['folder', 'registry', 'owner', 'duplicate', 'unknown']) {
        const { drive, open } = fixture(true);
        const space = await open();
        await space.getRoster();
        await space.beforeWrite('bitable', roster.appToken);
        if (change === 'folder') drive.files.get(drive.workspace.folderToken).parent_token = 'aDifferentFolder';
        if (change === 'registry') drive.files.delete('boxProof2');
        if (change === 'owner') drive.changedOwner = 'ou_different_owner';
        if (change === 'duplicate') drive.seed('roster', roster);
        if (change === 'unknown') drive.add('bitable', 'stranger', '直播间排班表');
        await assert.rejects(space.beforeWrite('bitable', change === 'unknown' ? 'stranger' : roster.appToken), /同步|所有者|文件夹/);
        assert.deepEqual(drive.writes, []);
    }
});

test('应用以开放 ID 持有私有文件时只信任创建时的所有者', async () => {
    const { drive, api } = fixture();
    const request = api.request;
    const alias = 'ou_example_app_alias';
    api.request = async (...args) => {
        const result = await request(...args);
        if (args[0].startsWith('/drive/v1/files/')) {
            for (const file of drive.files.values()) file.owner_id = alias;
        }
        return result;
    };
    const space = await createWorkspace(api, owner);
    assert.equal(space.workspace.appOpenId, alias);
    assert.equal((await inspectWorkspace(api, owner)).workspace.appOpenId, alias);
    drive.files.get(space.workspace.folderToken).owner_id = 'ou_replaced_owner';
    await assert.rejects(inspectWorkspace(api, owner), /同步|所有者/);
});

test('拒绝缺少内部工作表标识和重复标识的登记', async () => {
    const { drive, open } = fixture(true);
    drive.add('sheet', sheet.sheetToken, '直播间排班表');
    const space = await open();
    for (const tabIds of [[], ['abc', 'abc'], undefined, ['bad/id']]) {
        await assert.rejects(space.saveSheet({ ...sheet, tabIds }), /同步/);
    }
    assert.deepEqual(drive.writes, []);
});
