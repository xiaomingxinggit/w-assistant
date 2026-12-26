const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { shop, sample } = require('./live_archive_fixture');
const { parseRoom } = require('../src/collector/live-archive/report');
const { syncArchive, bindingPath } = require('../src/collector/live-archive/feishu');
const { fakeDrive } = require('./feishu-drive-fixture');

async function setup(t, personal = false) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'archive-test-'));
    t.after(() => fs.rm(directory, { force: true, recursive: true }));
    const appId = 'cli_synthetic', ownerId = 'ou_syntheticTestOwner', appSecret = 'unused';
    const drive = fakeDrive({ appId, ownerId, appSecret,
        roster: !personal && { appToken: 'roster', tableId: 'rosterTable', url: 'https://example.feishu.cn/base/roster' } });
    const personalDrive = personal && fakeDrive({ appId: ownerId, ownerId, appSecret, root: 'nodPersonal' });
    if (personal) {
        const { workspace } = drive;
        workspace.personalRoot = personalDrive.root;
        personalDrive.add('folder', workspace.folderToken, '小助手同步', personalDrive.root).url = workspace.folderUrl;
        drive.seed('workspace', workspace);
    }
    await fs.writeFile(path.join(directory, 'feishu-roster-sheet.json'),
        JSON.stringify({ version: 2, appId, ownerId, workspace: drive.workspace }));
    const settings = { directory, connectionConfig: async () => ({ appId, appSecret }), driveAccess: async () => 'personal' };
    const tables = new Map(), calls = [], steps = [];
    const app = { app_token: 'example', default_table_id: 'default', name: shop + '-直播大屏', url: 'https://test.feishu.cn/base/example' };
    let owner = personal ? ownerId : 'ou_generatedappalias', member = false;
    const base = '/bitable/v1/apps/example';
    const flags = {};
    const fetchImpl = async (url, options) => {
        const user = options.headers.Authorization === 'Bearer personal';
        const files = user ? personalDrive : drive;
        const handled = await files.handle(url, options);
        if (handled && flags.loseRegistration && options.body instanceof FormData) {
            flags.loseRegistration = false;
            throw Error('lost registration response');
        }
        if (handled) return handled;
        const path = new URL(url).pathname.slice('/open-apis'.length);
        const method = options.method;
        const input = options.body ? JSON.parse(options.body) : null;
        const ok = (data, extra = {}) => Response.json({ code: 0, data, ...extra });
        calls.push(method + ' ' + path);
        if (path.startsWith('/auth/')) return ok({}, { tenant_access_token: 'synthetic' });
        assert.equal(user, personal);
        if (path === '/authen/v1/user_info') return ok({ open_id: ownerId });
        if (path.endsWith('/metas/batch_query') && flags.deferOwner) {
            flags.deferOwner = false;
            return ok({ metas: [] });
        }
        if (path.endsWith('/metas/batch_query')) return ok({ metas: [{ doc_token: 'example',
            owner_id: flags.foreign ? 'ou_unknown' : flags.userOwned ? ownerId : owner }] });
        if (path.endsWith('/public')) {
            assert.equal(input.link_share_entity, 'closed');
            assert.equal(input.external_access_entity, 'closed');
            return ok({});
        }
        if (path.endsWith('/members')) {
            if (flags.deferMember) {
                flags.deferMember = false;
                return ok({ items: [] });
            }
            if (owner === ownerId && flags.breakRoles) throw Error('interrupted');
            if (method === 'POST') member = input.member_id === ownerId;
            if (owner === ownerId && flags.pending) {
                flags.pending = false;
                return ok({ items: [{ member_id: appId, perm: 'full_access' }] });
            }
            return ok({ items: member ? [{ member_id: ownerId, perm: 'full_access' }, { member_id: appId, perm: 'edit' }] : [{ member_type: 'appid', member_id: appId, perm: 'full_access' }] });
        }
        if (path.endsWith('/transfer_owner')) {
            assert.ok(member && url.includes('old_owner_perm=edit') && url.includes('stay_put=true'));
            owner = input.member_id;
            if (flags.moveOnTransfer) drive.files.delete(app.app_token);
            return ok({});
        }
        if (path.endsWith('/apps')) {
            assert.equal(input.name, app.name);
            assert.equal(input.time_zone, 'Asia/Shanghai');
            assert.equal(input.folder_token, drive.workspace.folderToken);
            files.add('bitable', app.app_token, app.name).url = app.url;
            tables.set('default', { table_id: 'default', name: '数据表', rows: [{ fields: {} }] });
            flags.abortOnCreate?.abort();
            if (flags.uncertain) throw Error('lost response');
            return ok({ app });
        }
        if (path === base) return ok({ app: flags.renamed ? { ...app, name: '大屏归档' } : app });
        const [id, section, action] = path.slice((base + '/tables/').length).split('/');
        if (!id && method === 'POST') {
            const table_id = 'tbl' + tables.size;
            tables.set(table_id, { ...input.table, table_id, rows: [] });
            if (flags.moveDuringSetup) drive.files.delete(app.app_token);
            flags.abortOnTable?.abort();
            return ok({ table_id });
        }
        const table = tables.get(id);
        if (method === 'DELETE') {
            assert.equal(id, app.default_table_id);
            tables.delete(id);
            return ok({});
        }
        if (action) {
            assert.equal(owner, ownerId);
            if (flags.fail && table.name.endsWith('商品')) return Response.json({ code: 1254103 });
            for (const row of input.records) {
                if (action === 'batch_create') table.rows.push({ record_id: 'rec' + table.rows.length, ...row });
                else if (action === 'batch_update') Object.assign(table.rows.find(r => r.record_id === row.record_id).fields, row.fields);
                else assert.fail(action);
            }
            return ok({ records: input.records });
        }
        if (flags.moveDuringComparison && section === 'records' && table.name.endsWith('商品')) drive.files.delete(app.app_token);
        const items = !id ? [...tables.values()] : section === 'fields' ? table.fields : table.rows;
        return ok({ items: items.length ? items : undefined, has_more: false, total: items.length });
    };
    const items = [parseRoom(shop, sample())];
    const write = signal => syncArchive({ shop, settings, rows: items, signal, fetchImpl, progress: message => steps.push(message) });
    return { write, items, calls, tables, flags, steps, file: bindingPath(settings, shop), drive };
}

async function existingPersonalShop(t) {
    const fixture = await setup(t, true);
    const { write, tables, file, calls, drive } = fixture;
    await write();
    await fs.rm(file);
    const marker = [...drive.files.values()].find(entry => entry.name === drive.writes[0]);
    drive.files.delete(marker.token);
    drive.writes.length = calls.length = 0;
    const [data, product] = [...tables.values()].filter(table => table.name.startsWith('直播大屏-'));
    tables.clear();
    tables.set('default', { table_id: 'default', name: '数据表', rows: [] });
    tables.set('data', { ...data, table_id: 'data' });
    tables.set('product', { ...product, table_id: 'product' });
    return fixture;
}

test('个人云盘已有店铺和两张子表时复用原件，不重建、不改权限，登记后拒绝同名替换', async t => {
    const { write, tables, calls, drive, file } = await existingPersonalShop(t);
    const result = await write();
    assert.equal(result.created, 0);
    assert.equal(result.updated, 0);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).tables, { data: 'data', product: 'product' });
    assert.equal(drive.writes.length, 1);
    assert.ok(!calls.some(call => /^(POST|PATCH|DELETE) (?:\/bitable|\/drive\/v\d+\/permissions)/.test(call)));
    tables.set('other', { ...tables.get('product'), table_id: 'other' });
    tables.delete('product');
    await assert.rejects(write, /子表.*不存在/);
    assert.ok(!calls.some(call => call.startsWith('POST /bitable')));
});

for (const key of ['data', 'product']) {
    test('个人云盘只补建缺失的直播大屏子表 ' + key, async t => {
        const { write, tables, calls, file } = await existingPersonalShop(t);
        const other = key === 'data' ? 'product' : 'data';
        const existing = structuredClone(tables.get(other));
        tables.delete(key);
        const result = await write();
        assert.equal(result.created, key === 'data' ? 1 : 3);
        assert.deepEqual(tables.get(other), existing);
        assert.ok(tables.has('default'));
        assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).tables[other], other);
        assert.equal((await write()).created, 0);
        assert.equal(calls.filter(call => call === 'POST /bitable/v1/apps/example/tables').length, 1);
        assert.ok(!calls.some(call => call.endsWith('/apps') || call.includes('/permissions/') || call.startsWith('DELETE')));
    });
}

test('个人云盘已有子表重名或字段不符时先停止，不补建其他子表', async t => {
    const { write, tables, calls, drive } = await existingPersonalShop(t);
    tables.delete('data');
    tables.set('copy', { ...tables.get('product'), table_id: 'copy' });
    await assert.rejects(write, /同名|重名|重复/);
    tables.delete('copy');
    tables.get('product').fields[0].type = 2;
    await assert.rejects(write, /字段/);
    assert.equal(drive.writes.length, 0);
    assert.ok(!calls.some(call => call.startsWith('POST /bitable')));
});

test('个人云盘补建中断后沿用原子表，不改原件权限，完成登记后不重新认领', async t => {
    const { write, tables, flags, calls, drive } = await existingPersonalShop(t);
    tables.delete('data');
    const stop = flags.abortOnTable = new AbortController();
    await assert.rejects(write(stop.signal), { name: 'AbortError' });
    tables.get('product').name = '原有商品';
    assert.equal((await write()).created, 1);
    assert.equal(calls.filter(call => call === 'POST /bitable/v1/apps/example/tables').length, 1);
    assert.ok(!calls.some(call => call.includes('/permissions/')));
    const marker = [...drive.files.values()].find(entry => entry.name === drive.writes[0]);
    drive.files.delete(marker.token);
    calls.length = 0;
    await assert.rejects(write, /登记|绑定/);
    assert.ok(!calls.some(call => call.includes('/bitable/')));
});

test('重装后从原应用专用目录恢复店铺和子表标识，只比对数据，不建表、转交或重复写入', async t => {
    const { write, file, calls, flags, drive } = await setup(t);
    const original = await write();
    await fs.rm(file);
    drive.files.get('example').name = '大屏归档';
    drive.add('bitable', 'other', shop + '-直播大屏');
    flags.renamed = true;
    calls.length = 0;
    const restored = await write();
    assert.deepEqual(restored, { ...original, created: 0, updated: 0 });
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).ready, true);
    assert.equal(drive.writes.length, 1);
    assert.ok(!calls.some(call => call.includes('/apps/other') || call.includes('/permissions/other')));
    assert.ok(!calls.some(call => /^(POST|PATCH|DELETE) (?:\/bitable|\/drive\/v\d+\/permissions)/.test(call)));
});

test('登记回执丢失后沿用已登记标识，跳过重复转交和登记', async t => {
    const { write, calls, drive, flags, file } = await setup(t);
    flags.loseRegistration = true;
    await assert.rejects(write, /无法连接飞书/);
    assert.ok(!JSON.parse(await fs.readFile(file, 'utf8')).ready);
    assert.ok(!calls.some(call => call.includes('/records/batch_')));
    assert.equal((await write()).created, 4);
    assert.equal(drive.writes.length, 1);
    assert.equal(calls.filter(call => call.endsWith('/transfer_owner')).length, 1);
    assert.equal(calls.filter(call => call.endsWith('/apps')).length, 1);
});

test('本机仍有就绪绑定但云端登记丢失，文件改名也不重建或接管', async t => {
    const { write, calls, drive } = await setup(t);
    await write();
    drive.files.get('example').name = '大屏归档';
    const registration = [...drive.files.values()].find(file => file.name === drive.writes[0]);
    drive.files.delete(registration.token);
    calls.length = 0;
    await assert.rejects(write, /绑定|登记|不一致/);
    assert.ok(!calls.some(call => call.includes('/bitable/')));
    assert.equal(drive.writes.length, 1);
});

test('本地就绪绑定被换成其他表或调换子表时，停止在读取业务表之前', async t => {
    const { write, file, calls } = await setup(t);
    await write();
    const binding = JSON.parse(await fs.readFile(file, 'utf8'));
    for (const patch of [
        { appToken: 'other', url: 'https://test.feishu.cn/base/other' },
        { tables: { data: binding.tables.product, product: binding.tables.data } }
    ]) {
        await fs.writeFile(file, JSON.stringify({ ...binding, ...patch }));
        calls.length = 0;
        await assert.rejects(write, /绑定|不一致/);
        assert.ok(!calls.some(call => call.includes('/bitable/v1/apps/other') || call.includes('/bitable/v1/apps/example')));
    }
});

test('专用目录中有未登记的同名文件，拒绝认领和重复创建', async t => {
    const { write, calls, drive } = await setup(t);
    drive.add('bitable', 'other', shop + '-直播大屏');
    await assert.rejects(write, /同名|登记|绑定|冲突/);
    assert.ok(!calls.some(call => call.includes('/bitable/') || call.includes('/permissions/other')));
});

test('目录外的同名文档及目录里的其他表格保持原样', async t => {
    const { write, calls, drive } = await setup(t);
    drive.add('bitable', 'outside', shop + '-直播大屏', drive.root);
    drive.add('bitable', 'personal', '我的记录');
    const original = structuredClone([drive.files.get('outside'), drive.files.get('personal')]);
    assert.equal((await write()).created, 4);
    assert.deepEqual([drive.files.get('outside'), drive.files.get('personal')], original);
    assert.ok(!calls.some(call => /outside|personal/.test(call)));
    assert.equal(drive.files.get('example').parent_token, drive.workspace.folderToken);
});

test('已登记的直播大屏移出专用目录后，拒绝读写业务表或创建替代文件', async t => {
    const { write, calls, drive } = await setup(t);
    await write();
    drive.files.delete('example');
    calls.length = 0;
    await assert.rejects(write, /目录|文件夹|文件|绑定/);
    assert.ok(!calls.some(call => call.includes('/bitable/')));
});

test('创建首张子表后文件移出专用目录，停止后续建表、删除和转交', async t => {
    const { write, tables, calls, flags } = await setup(t);
    flags.moveDuringSetup = true;
    await assert.rejects(write, /目录|文件夹|文件|绑定/);
    assert.deepEqual([...tables.keys()], ['default', 'tbl1']);
    assert.ok(!calls.some(call => call.endsWith('/transfer_owner')));
});

test('转交期间文件移出专用目录，不登记本地就绪状态或写入场次', async t => {
    const { write, calls, flags, file } = await setup(t);
    flags.moveOnTransfer = true;
    await assert.rejects(write, /目录|文件夹|文件|绑定/);
    assert.ok(!JSON.parse(await fs.readFile(file, 'utf8')).ready);
    assert.ok(!calls.some(call => call.includes('/records/batch_')));
});

test('比对数据期间移出专用目录，在写入变化前重新核对文件位置', async t => {
    const { write, calls, flags, items } = await setup(t);
    await write();
    items[0].products[0].累计成交金额 = 20;
    flags.moveDuringComparison = true;
    calls.length = 0;
    await assert.rejects(write, /目录|文件夹|文件|绑定/);
    assert.ok(!calls.some(call => call.includes('/records/batch_')));
});

test('中断后被替换的待建文件不能用于建子表或转交', async t => {
    const { write, flags, file, calls } = await setup(t);
    const stop = flags.abortOnCreate = new AbortController();
    await assert.rejects(write(stop.signal), { name: 'AbortError' });
    const binding = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, JSON.stringify({ ...binding, appToken: 'other', url: 'https://test.feishu.cn/base/other' }));
    calls.length = 0;
    await assert.rejects(write, /绑定|不一致|校验/);
    assert.ok(!calls.some(call => call.includes('/bitable/v1/apps/other') || call.includes('/permissions/other')));
});

test('建表中断后文件已由本人接管，不在未完成核对的文件中改动子表', async t => {
    const { write, flags, calls } = await setup(t);
    const stop = flags.abortOnCreate = new AbortController();
    await assert.rejects(write(stop.signal), { name: 'AbortError' });
    flags.userOwned = true;
    calls.length = 0;
    await assert.rejects(write, /所有者|应用|权限/);
    assert.ok(!calls.some(call => /^(POST|PATCH|DELETE) (?:\/bitable|\/drive\/v\d+\/permissions)/.test(call)));
});

test('创建子表期间停止仍保存准确标识，恢复时使用原表而不依赖名称', async t => {
    const { write, flags, file, tables } = await setup(t);
    const stop = flags.abortOnTable = new AbortController();
    await assert.rejects(write(stop.signal), { name: 'AbortError' });
    const pending = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(pending.tables.data, 'tbl1');
    tables.get('tbl1').name = '已改名的场次表';
    assert.equal((await write()).created, 4);
    assert.equal(tables.size, 2);
    assert.equal(tables.get('tbl1').rows.length, 1);
});

test('待建文件内既有同名子表未登记时，不按名称认领或另建', async t => {
    const { write, flags, calls, tables } = await setup(t);
    const stop = flags.abortOnCreate = new AbortController();
    await assert.rejects(write(stop.signal), { name: 'AbortError' });
    tables.set('other', { table_id: 'other', name: '直播大屏-数据', fields: [], rows: [] });
    calls.length = 0;
    await assert.rejects(write, /同名|绑定/);
    assert.ok(!calls.some(call => call.includes('/tables/other') || call.startsWith('POST /bitable')));
});

test('先建两张带类型的子表并转交本人，主表改名后仍可复用，数据不变时只读', async t => {
    const { write, tables, calls, items, flags } = await setup(t);
    const result = await write();
    assert.deepEqual([result.sessions, result.products, result.created], [1, 3, 4]);
    assert.match(result.productUrl, /^https:\/\/test.feishu.cn\/base\/example\?table=tbl/);
    assert.deepEqual([...tables.values()].map(x => x.name), ['直播大屏-数据', '直播大屏-商品']);
    const [data, products] = tables.values();
    for (const [table, record] of [[data, items[0].summary], [products, items[0].products[0]]]) {
        assert.deepEqual(table.fields.map(f => f.field_name).sort(), Object.keys(record).sort());
        assert.equal(table.fields.find(f => f.field_name === '开播日期').type, 5);
        assert.equal(table.fields.find(f => f.field_name === '场次ID').type, 1);
        assert.equal(table.fields.find(f => f.field_name === '直播大屏').type, 15);
    }
    products.rows[0].fields.退款率 = '0.123';
    products.rows.push({ fields: { 商品名称: '本人填写' } });
    flags.renamed = true;
    const again = await write();
    assert.deepEqual([again.created, again.updated], [0, 0]);
    items[0].products[0].累计成交金额 = 20;
    const fixed = await write();
    assert.equal(fixed.updated, 1);
    assert.equal(products.rows[0].fields.累计成交金额, 20);
    assert.equal(products.rows.length, 4);
    assert.equal(calls.filter(s => s.endsWith('/apps')).length, 1);
    assert.equal(calls.filter(s => s.endsWith('/transfer_owner')).length, 1);
});

test('中断后沿用原店表，检测所有权、记录重复和字段变化', async t => {
    const { write, tables, flags } = await setup(t);
    flags.fail = true;
    await assert.rejects(write, /上限/);
    flags.fail = false;
    assert.equal((await write()).created, 3);
    flags.foreign = true;
    await assert.rejects(write, /所有者/);
    flags.foreign = false;
    const [data] = tables.values();
    data.rows.push(structuredClone(data.rows[0]));
    await assert.rejects(write, /重复/);
    data.rows.pop();
    data.fields[0].type = 2;
    await assert.rejects(write, /字段/);
});
test('所有权刚转交时等待协作者列表刷新，不重复转交', async t => {
    const { flags, write, calls } = await setup(t);
    flags.pending = true;
    assert.equal((await write()).created, 4);
    assert.equal(calls.filter(s => s.endsWith('/transfer_owner')).length, 1);
});

test('已同步场次缩减少于飞书商品集合时不覆盖场次汇总或手填备注', async t => {
    const { items, tables, write, calls } = await setup(t);
    await write();
    const [data, products] = tables.values();
    products.rows[2].fields.备注 = '保留';
    items[0].products.pop();
    items[0].summary.商品数 = 2;
    calls.length = 0;
    await assert.rejects(write, /多余|不一致/);
    assert.ok(!calls.some(path => path.includes('batch_update')));
    assert.equal(data.rows[0].fields.商品数, 3);
    assert.equal(products.rows[2].fields.备注, '保留');
    items[0].products = [];
    items[0].summary.商品数 = 0;
    await assert.rejects(write, /多余|不一致/);
});

test('创建大表期间停止，保存返回的表标识后再停止，恢复不建第二份', async t => {
    const { write, flags, calls } = await setup(t);
    const stop = flags.abortOnCreate = new AbortController();
    await assert.rejects(write(stop.signal), { name: 'AbortError' });
    assert.equal(calls.filter(s => s.endsWith('/tables')).length, 0);
    flags.abortOnCreate = null;
    await write();
    assert.equal(calls.filter(s => s.endsWith('/apps')).length, 1);
});

test('建表结果不确定时阻止盲目重复创建', async t => {
    const { write, flags, calls } = await setup(t);
    flags.uncertain = true;
    await assert.rejects(write);
    flags.uncertain = false;
    await assert.rejects(write, /创建结果|建表结果/);
    assert.equal(calls.filter(s => s.endsWith('/apps')).length, 1);
});

test('新表元数据与协作者尚未返回时重读，转交后立即被改名也可恢复', async t => {
    const { write, flags, calls } = await setup(t);
    flags.deferOwner = flags.deferMember = flags.breakRoles = true;
    await assert.rejects(write, /无法连接飞书/);
    flags.breakRoles = false;
    flags.renamed = true;
    await write();
    assert.equal(calls.filter(s => s.endsWith('/apps')).length, 1);
    assert.equal(calls.filter(s => s.endsWith('/transfer_owner')).length, 1);
});
