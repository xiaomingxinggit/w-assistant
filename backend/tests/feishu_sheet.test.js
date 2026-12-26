const test = require('node:test');
const assert = require('node:assert/strict');
const { config, schedule, fakeFeishu } = require('./feishu-fixture');
const { syncFeishuRoster } = require('../src/collector/feishu-base');
const { syncSheet, assertAppOwned, transferCreatedDocument } = require('../src/collector/feishu-sheet');
const { FeishuSync } = require('../src/collector/feishu-sync');
const { filename } = require('../src/collector/dingtalk-roster');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const ownerId = 'ou_verified_owner';
const url = 'https://example.feishu.cn/sheets/native1';
const key = createHash('sha256').update([config.appId, config.appToken, config.tableId].join('/')).digest('hex');
const binding = { version: 2, appId: config.appId, ownerId, baseToken: config.appToken, key };
const personal = { ...binding, workspace: { folderToken: 'personalFolder', personalRoot: 'personalRoot' } };

test('个人云盘只核对本人所有权，新建时关闭公开分享，不添加协作者或转交', async () => {
    for (const type of ['sheet', 'bitable']) {
        const writes = [];
        let current = ownerId;
        const request = async (path, body, binary, method) => {
            if (path.endsWith('/metas/batch_query')) {
                assert.deepEqual(body.request_docs, [{ doc_token: 'demo', doc_type: type }]);
                return { data: { metas: [{ doc_token: 'demo', owner_id: current }] } };
            }
            writes.push({ path, body, method });
        };
        await assertAppOwned(request, type, 'demo', personal);
        await transferCreatedDocument(request, type, 'demo', personal);
        assert.deepEqual(writes, []);
        await transferCreatedDocument(request, type, 'demo', personal, true);
        assert.deepEqual(writes, [{ path: '/drive/v2/permissions/demo/public?type=' + type, method: 'PATCH',
            body: { external_access_entity: 'closed', link_share_entity: 'closed' } }]);
        current = config.appId;
        await assert.rejects(assertAppOwned(request, type, 'demo', personal), /所有者/);
        await assert.rejects(transferCreatedDocument(request, type, 'demo', personal, true), /所有者/);
        assert.equal(writes.length, 1);
    }
});

async function boundSheet(api, previous, imported = previous) {
    const base = { ...binding, workspace: api.drive.workspace };
    await syncFeishuRoster({ config, roster: previous, binding: base, fetchImpl: api.fetchImpl });
    const cloud = { sheetToken: 'native1', url, hash: imported.hash, tabIds: ['month'] };
    api.drive.seedSheet(cloud);
    const file = [...api.records.values()].find(r => r.岗位 === '原件');
    file.原始排班 = url;
    api.writes.length = 0;
    return { ...base, ...cloud, hash: previous.hash };
}

function sheetApi(api, { current = '小东', failReadback = false, owner = ownerId, tabId = 'month' } = {}) {
    const updates = [];
    const values = [['日期', '2026-12-05'], ['直播号', 'chikoku鞋类旗舰店'], ['时间', '主播', '中控'], ['', current + '\n9:00-12:30']];
    const ok = data => Response.json({ code: 0, data });
    api.override = (endpoint, body) => {
        if (endpoint.endsWith('/metas/batch_query') && JSON.parse(body).request_docs[0].doc_type === 'sheet') {
            const { doc_token } = JSON.parse(body).request_docs[0];
            return ok({ metas: [{ doc_token, owner_id: owner }] });
        }
        if (/\/native[12]\/members$/.test(endpoint)) return ok({ items: [
            { member_id: config.appId, perm: 'edit' }, { member_id: ownerId, perm: 'full_access' }
        ] });
        if (endpoint.endsWith('/sheets/query')) return ok({ sheets: [{
            title: '排班', index: 0, sheet_id: tabId, grid_properties: { column_count: 3, row_count: 200 }
        }] });
        if (endpoint.includes('/values/')) return ok({ valueRange: { values } });
        if (endpoint.endsWith('/values_batch_update')) {
            const { valueRanges } = JSON.parse(body);
            updates.push(...valueRanges);
            if (!failReadback) values[3][1] = valueRanges[0].values[0][0];
            return ok({ responses: valueRanges.map(() => ({ updatedCells: 1 })) });
        }
    };
    return updates;
}

function discoveredSheet({ previous, roster, previousUrl = previous && url, sheet = personal, alter, ...cloud }) {
    const api = {};
    const updates = sheetApi(api, cloud);
    const saved = [];
    const table = {
        async request(path, body) {
            assert.doesNotMatch(path, /permissions|import_tasks|upload_all/);
            const response = api.override(path, JSON.stringify(body));
            const result = await response.json();
            alter?.(result.data);
            return result;
        },
        upload: assert.fail
    };
    const space = {
        getSheet(pending, link) {
            assert.equal(pending, undefined);
            assert.equal(link, previousUrl);
            return { sheetToken: 'native1', url, discovered: true };
        },
        saveSheet(value) { saved.push(value); },
        beforeWrite(type, token) {
            assert.equal(type, 'sheet');
            assert.equal(token, saved[0].sheetToken);
        },
        beforeImport: assert.fail
    };
    const run = () => syncSheet({ table, space, roster, sheet, previous: previous?.bytes, previousHash: previous?.hash,
        previousUrl, progress() {}, saveSheet: assert.fail });
    return { run, saved, updates };
}

test('个人云盘原版表匹配本次或上次原件才登记，改班复用同一份电子表格', async () => {
    const before = schedule();
    const roster = schedule('小北');
    for (const [previous, current, hash, writes] of [
        [undefined, '小北', roster.hash, 0], [before, '小北', roster.hash, 0], [before, '小东', before.hash, 1]
    ]) {
        const { saved, updates, run } = discoveredSheet({ previous, current, roster });
        const result = await run();
        assert.deepEqual(saved, [{ sheetToken: 'native1', url, hash, tabIds: ['month'] }]);
        assert.deepEqual(result.binding, { ...personal, sheetToken: 'native1', url, hash: roster.hash, tabIds: ['month'] });
        assert.equal(result.native.sheetUrl, url);
        assert.equal(updates.length, writes);
    }
});

test('未登记原版表的所有者、链接、版式或内容不符时不登记、不写入、不另行导入', async () => {
    const previous = schedule();
    const roster = schedule('小北');
    for (const problem of [
        { owner: 'ou_someone_else' }, { previousUrl: url + 'other' }, { current: '手工修改' },
        { alter: data => { if (data.sheets) data.sheets[0].title = '手工表'; } },
        { alter: data => { data.valueRange?.values.push(['其他数据']); } },
        { alter: data => { if (data.sheets) data.sheets[0].merges = [{ end_row_index: 1, end_column_index: 2 }]; } },
        { sheet: { ...personal, sheetToken: 'native1', url, hash: previous.hash, tabIds: ['replaced'] } },
        { sheet: { ...binding, workspace: { folderToken: 'applicationFolder' } } }
    ]) {
        const { saved, updates, run } = discoveredSheet({ previous, roster, ...problem });
        await assert.rejects(run(), /版式|所有者|核对|绑定|登记/);
        assert.deepEqual(saved, []);
        assert.deepEqual(updates, []);
    }
});

test('普通改班沿用原电子表格，更新单元格与原件行链接，重复同步只读', async () => {
    const api = fakeFeishu();
    const before = schedule();
    const next = schedule('小北');
    const opts = { config, fetchImpl: api.fetchImpl };
    let sheet = await boundSheet(api, before);
    const updates = sheetApi(api);
    const sync = () => syncFeishuRoster({ ...opts, roster: next, sheet, saveSheet: async data => { sheet = data; } });
    const result = await sync();
    assert.equal(result.sheetUrl, url);
    assert.deepEqual(result.sheetIds, { 排班: 'month' });
    assert.equal(sheet.hash, next.hash);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].range, 'month!B4:B4');
    assert.equal(updates[0].values[0][0].replaceAll('\r', ''), '小北\n9:00-12:30');
    assert.equal([...api.records.values()].find(r => r.岗位 === '原件').原始排班, url);
    api.writes.length = 0;
    await sync();
    assert.equal(updates.length, 1);
    assert.deepEqual(api.writes, []);
});

test('电子表格回读不符、所有权变更或绑定异常时不覆盖多维表格', async () => {
    for (const options of [{ failReadback: true }, { owner: 'ou_other_account' }, { url: 'https://evil.test/sheets/native1' }]) {
        const api = fakeFeishu();
        const roster = schedule();
        const opts = { config, roster, fetchImpl: api.fetchImpl };
        const original = await boundSheet(api, roster);
        const updates = sheetApi(api, options);
        const sheet = { ...original, url: options.url || url };
        await assert.rejects(syncFeishuRoster({ ...opts, sheet, roster: schedule('小北'), saveSheet: assert.fail }), /电子表格|所有者|绑定/);
        assert.deepEqual(api.writes, []);
        if (!options.failReadback) assert.deepEqual(updates, []);
    }
});

test('重装后按登记的电子表格和已校验的最新原件恢复，重复同步不导入、不重写', async () => {
    const api = fakeFeishu();
    const roster = schedule('小北');
    const expected = await boundSheet(api, roster, schedule());
    const updates = sheetApi(api, { current: '小北' });
    let sheet = { ...binding, workspace: api.drive.workspace };
    const run = () => syncFeishuRoster({ config, roster, fetchImpl: api.fetchImpl, sheet,
        saveSheet: async value => { sheet = value; } });
    assert.equal((await run()).sheetUrl, url);
    assert.deepEqual(sheet, expected);
    assert.equal((await run()).sheetUrl, url);
    assert.deepEqual(updates, []);
    assert.deepEqual(api.writes, []);
    assert.deepEqual(api.drive.writes, []);
});

test('重装后拒绝覆盖云端较新月份或同月较晚修改的排班', async () => {
    const XLSX = require('xlsx-js-style/dist/xlsx.bundle.js');
    function datedRoster(date, modifiedAt, name) {
        const book = XLSX.read(schedule(name).bytes, { type: 'buffer' });
        book.Sheets.排班.B1 = { t: 's', v: date };
        book.Props = { ModifiedDate: new Date(modifiedAt) };
        const bytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
        return { bytes, hash: createHash('sha256').update(bytes).digest('hex') };
    }
    const cloud = datedRoster('2026-12-05', '2026-12-05T09:00:00Z', '小东');
    for (const roster of [datedRoster('2026-11-30', '2026-12-05T10:00:00Z', '小北'),
        datedRoster('2026-12-05', '2026-12-05T08:00:00Z', '小北')]) {
        const api = fakeFeishu();
        await boundSheet(api, cloud);
        const updates = sheetApi(api);
        const sheet = { ...binding, workspace: api.drive.workspace };
        await assert.rejects(syncFeishuRoster({ config, roster, sheet, fetchImpl: api.fetchImpl, saveSheet: async () => {} }),
            /早于|较新/);
        assert.deepEqual(updates, []);
        assert.deepEqual(api.writes, []);
        assert.deepEqual(api.drive.writes, []);
    }
});

test('不能通过本地换表、云端移走、未登记的同名表或篡改原件行来改写排班', async () => {
    for (const problem of ['local', 'moved', 'unknown', 'link', 'missing', 'bytes']) {
        const api = fakeFeishu();
        const roster = schedule();
        const original = await boundSheet(api, roster);
        const file = [...api.records.values()].find(row => row.岗位 === '原件');
        const foreign = { sheetToken: 'foreign', url: 'https://example.feishu.cn/sheets/foreign' };
        const sheet = problem === 'local' ? { ...original, ...foreign } : { ...binding, workspace: api.drive.workspace };
        if (problem === 'local') api.drive.add('sheet', 'foreign', '手工排班表');
        if (problem === 'moved') api.drive.files.get(original.sheetToken).parent_token = api.drive.root;
        if (problem === 'unknown') {
            for (const [token, item] of api.drive.files) {
                if (item.name === 'w-assistant-v1-sheet-1.json') api.drive.files.delete(token);
            }
        }
        if (problem === 'link') file.原始排班 = foreign.url;
        if (problem === 'missing') file.附件 = [];
        if (problem === 'bytes') api.files.set('file1', Buffer.from('invalid'));
        const requests = [];
        api.override = (path, body) => {
            if (path.startsWith('/sheets/') || path.includes('/import_tasks') || path.includes('/upload_all') ||
                (path.endsWith('/metas/batch_query') && JSON.parse(body).request_docs[0].doc_token === 'foreign')) {
                requests.push(path);
            }
        };
        await assert.rejects(syncFeishuRoster({ config, roster: schedule('小北'), sheet, fetchImpl: api.fetchImpl, saveSheet: assert.fail }),
            /绑定|文件夹|目录|登记|核对|原件|排班|电子表格|移/, problem);
        assert.deepEqual(requests, [], problem);
        assert.deepEqual(api.writes, [], problem);
        assert.deepEqual(api.drive.writes, [], problem);
    }
});

test('电子表格在读取期间被移出目录，写入前停止并保留班次', async () => {
    const api = fakeFeishu();
    const sheet = await boundSheet(api, schedule());
    const updates = sheetApi(api);
    const original = api.override;
    api.override = (path, ...args) => {
        if (path.includes('/values/')) api.drive.files.get(sheet.sheetToken).parent_token = api.drive.root;
        return original(path, ...args);
    };
    await assert.rejects(syncFeishuRoster({ config, roster: schedule('小北'), sheet, fetchImpl: api.fetchImpl, saveSheet: async () => {} }),
        /文件夹|目录|移动/);
    assert.deepEqual(updates, []);
    assert.deepEqual(api.writes, []);
});

test('原工作表被同名同内容的手工工作表替换，正常同步和重装恢复都不得写入', async () => {
    const api = fakeFeishu();
    const local = await boundSheet(api, schedule());
    const updates = sheetApi(api, { tabId: 'manual' });
    for (const sheet of [local, { ...binding, workspace: api.drive.workspace }]) {
        await assert.rejects(syncFeishuRoster({ config, roster: schedule('小北'), sheet, fetchImpl: api.fetchImpl,
            saveSheet: async () => {} }), /工作表|登记/);
    }
    assert.deepEqual(updates, []);
    assert.deepEqual(api.writes, []);
    assert.deepEqual(api.drive.writes, []);
});

test('读取单元格后电子表格被转交其他人，写入前停止', async () => {
    const api = fakeFeishu();
    const sheet = await boundSheet(api, schedule());
    const updates = sheetApi(api);
    const original = api.override;
    let moved = false;
    api.override = (path, body, ...rest) => {
        if (path.includes('/values/')) moved = true;
        if (moved && path.endsWith('/metas/batch_query') && JSON.parse(body).request_docs[0].doc_token === 'native1') {
            return Response.json({ code: 0, data: { metas: [{ doc_token: 'native1', owner_id: 'ou_different_user' }] } });
        }
        return original(path, body, ...rest);
    };
    await assert.rejects(syncFeishuRoster({ config, roster: schedule('小北'), sheet, fetchImpl: api.fetchImpl,
        saveSheet: async () => {} }), /所有者|转交|核对/);
    assert.deepEqual(updates, []);
    assert.deepEqual(api.writes, []);
});

test('读取班次后多维表格被转交其他人，第一批写入前停止', async () => {
    const api = fakeFeishu();
    let moved = false;
    api.override = (path, body) => {
        if (path.endsWith('/records')) moved = true;
        if (moved && path.endsWith('/metas/batch_query') && JSON.parse(body).request_docs[0].doc_token === config.appToken) {
            return Response.json({ code: 0, data: { metas: [{ doc_token: config.appToken, owner_id: 'ou_different_user' }] } });
        }
    };
    await assert.rejects(syncFeishuRoster({ config, roster: schedule(), binding: { ...binding, workspace: api.drive.workspace },
        fetchImpl: api.fetchImpl }), /所有者|转交|核对/);
    assert.deepEqual(api.writes, []);
    assert.equal(api.files.size, 0);
});

function importApi(api, roster, token = 'native1') {
    sheetApi(api);
    const base = api.override;
    const log = { imports: 0, transfers: 0 };
    let restricted = false, shared = false;
    api.override = (endpoint, body, _signal, params) => {
        if (endpoint.endsWith('/upload_all') && body.get('parent_type') === 'ccm_import_open') {
            assert.equal(body.get('size'), String(roster.bytes.length));
            return Response.json({ code: 0, data: { file_token: 'up' } });
        }
        if (endpoint.endsWith('/import_tasks')) {
            log.imports++;
            assert.deepEqual(JSON.parse(body).point, { mount_type: 1, mount_key: api.drive.workspace.folderToken });
            return Response.json({ code: 0, data: { ticket: 'testTicket' } });
        }
        if (endpoint.endsWith('/import_tasks/testTicket')) {
            api.drive.add('sheet', token, '直播间排班表');
            return Response.json({ code: 0, data: { result: { job_status: 0, token, url: 'https://example.feishu.cn/sheets/' + token } } });
        }
        if (endpoint.endsWith('/metas/batch_query') && JSON.parse(body).request_docs[0].doc_token === token && !log.transfers) {
            return Response.json({ code: 0,
                data: { metas: [{ owner_id: config.appId, doc_token: token }] } });
        }
        if (endpoint.endsWith('/public')) {
            assert.deepEqual(JSON.parse(body), { external_access_entity: 'closed', link_share_entity: 'closed' });
            if (log.failRestriction && !restricted) {
                restricted = true;
                return Response.json({ code: 99991672 });
            }
            restricted = true;
            return Response.json({ code: 0, data: {} });
        }
        if (endpoint.endsWith('/' + token + '/members') && !log.transfers) {
            if (body) {
                shared = JSON.parse(body).member_id === ownerId;
                return Response.json({ code: 0, data: {} });
            }
            return Response.json({ code: 0, data: { items: [{ member_id: config.appId, perm: 'full_access' }] } });
        }
        if (endpoint.endsWith('/transfer_owner')) {
            assert.ok(shared && restricted);
            assert.equal(params.get('stay_put'), 'true');
            assert.deepEqual(JSON.parse(body), { member_type: 'openid', member_id: ownerId });
            log.transfers++;
            return Response.json({ code: 0, data: {} });
        }
        return base(endpoint, body);
    };
    return log;
}

test('首次导入记录任务，失败续传不重复建表，转交本人并校验应用只保留编辑', async () => {
    const api = fakeFeishu();
    const roster = schedule();
    let state = { ...binding, workspace: api.drive.workspace };
    const log = importApi(api, roster);
    log.failRestriction = true;
    const run = () => syncFeishuRoster({ config, roster, fetchImpl: api.fetchImpl, sheet: state,
        saveSheet: async item => { state = JSON.parse(JSON.stringify(item)); } });
    await assert.rejects(run(), /权限/);
    assert.equal(api.records.size, 0);
    assert.deepEqual(state.pending.tabIds, ['month']);
    const original = state;
    state = { ...state, pending: { ...state.pending, sheetToken: 'foreign', url: 'https://example.feishu.cn/sheets/foreign' } };
    api.drive.add('sheet', 'foreign', '另一个表');
    await assert.rejects(run(), /导入|绑定|记录/);
    assert.equal(log.transfers, 0);
    api.drive.files.delete('foreign');
    state = original;
    assert.equal((await run()).sheetUrl, url);
    assert.equal((await run()).sheetUrl, url);
    assert.equal(log.imports, 1);
    assert.equal(log.transfers, 1);
    assert.equal(state.ownerId, ownerId);
    assert.equal(state.hash, roster.hash);
    assert.deepEqual(api.drive.writes, ['w-assistant-v1-sheet-1.json']);
    const entry = JSON.parse([...api.drive.uploads.values()].at(-1)).value;
    assert.deepEqual(entry, { sheetToken: 'native1', url, hash: roster.hash, tabIds: ['month'] });
});

test('待转交的工作表被替换时不转交、不登记，也不接受本地伪造的工作表标识', async () => {
    const api = fakeFeishu();
    const roster = schedule();
    let sheet = { ...binding, workspace: api.drive.workspace };
    const log = importApi(api, roster);
    log.failRestriction = true;
    const run = () => syncFeishuRoster({ config, roster, fetchImpl: api.fetchImpl, sheet,
        saveSheet: async item => { sheet = JSON.parse(JSON.stringify(item)); } });
    await assert.rejects(run(), /权限/);
    const original = api.override;
    api.override = (path, ...rest) => path.endsWith('/sheets/query') ?
        Response.json({ code: 0, data: { sheets: [{ title: '排班', index: 0, sheet_id: 'manual' }] } }) : original(path, ...rest);
    await assert.rejects(run(), /工作表|登记/);
    sheet.pending.tabIds = ['manual'];
    await assert.rejects(run(), /导入记录|绑定/);
    assert.equal(log.transfers, 0);
    assert.deepEqual(api.drive.writes, []);
    assert.deepEqual(api.writes, []);
});

test('导入多张工作表先拒绝重复标识，成功后仅按工作表顺序登记标识', async () => {
    const XLSX = require('xlsx-js-style/dist/xlsx.bundle.js');
    const book = XLSX.read(schedule().bytes, { type: 'buffer' });
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([]), '备份');
    const bytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
    const roster = { bytes, hash: createHash('sha256').update(bytes).digest('hex') };
    const api = fakeFeishu();
    let sheet = { ...binding, workspace: api.drive.workspace };
    const log = importApi(api, roster);
    const original = api.override;
    let second = 'month';
    api.override = (path, ...args) => path.endsWith('/sheets/query') ? Response.json({ code: 0, data: { sheets: [
        { title: '备份', sheet_id: second, index: 1 }, { title: '排班', sheet_id: 'month', index: 0 }
    ] } }) : original(path, ...args);
    const run = () => syncFeishuRoster({ config, roster, fetchImpl: api.fetchImpl, sheet,
        saveSheet: async item => { sheet = JSON.parse(JSON.stringify(item)); } });
    await assert.rejects(run(), /工作表/);
    assert.equal(log.transfers, 0);
    assert.deepEqual(api.drive.writes, []);
    second = 'backup';
    assert.deepEqual((await run()).sheetIds, { 排班: 'month', 备份: 'backup' });
    assert.deepEqual(JSON.parse([...api.drive.uploads.values()].at(-1)).value.tabIds, ['month', 'backup']);
    assert.equal(log.imports, 1);
});

test('换版式导入已受理但丢失响应，重启后保留待核对状态且不重复导入', async () => {
    const api = fakeFeishu();
    const roster = schedule();
    let sheet = await boundSheet(api, schedule('小东', 2));
    const log = importApi(api, roster, 'native2');
    const original = api.override;
    api.override = (path, ...args) => {
        const response = original(path, ...args);
        if (path.endsWith('/import_tasks')) {
            api.drive.add('sheet', 'native2', '直播间排班表');
            throw new Error('response lost');
        }
        return response;
    };
    const run = () => syncFeishuRoster({ config, roster, fetchImpl: api.fetchImpl, sheet,
        saveSheet: async item => { sheet = JSON.parse(JSON.stringify(item)); } });
    await assert.rejects(run(), /不确定|核对/);
    assert.equal(sheet.pending?.creating, true);
    api.override = original;
    await assert.rejects(run(), /不确定|核对/);
    sheet = { ...binding, workspace: api.drive.workspace };
    await assert.rejects(run(), /未登记|重复|核对/);
    assert.equal(log.imports, 1);
    assert.equal(log.transfers, 0);
    assert.deepEqual(api.drive.writes, []);
    assert.deepEqual(api.writes, []);
});

test('飞书明确拒绝导入才允许重新提交', async () => {
    const api = fakeFeishu();
    const roster = schedule();
    let sheet = { ...binding, workspace: api.drive.workspace };
    const log = importApi(api, roster);
    const original = api.override;
    api.override = (path, ...args) => path.endsWith('/import_tasks') ?
        Response.json({ code: 99991672 }) : original(path, ...args);
    const run = () => syncFeishuRoster({ config, roster, fetchImpl: api.fetchImpl, sheet,
        saveSheet: async item => { sheet = JSON.parse(JSON.stringify(item)); } });
    await assert.rejects(run(), /权限/);
    assert.equal(sheet.pending, undefined);
    api.override = original;
    assert.equal((await run()).sheetUrl, url);
    assert.equal(log.imports, 1);
});

test('停止发生在保存提交记录期间，尚未向飞书提交的任务可以重新开始', async () => {
    const api = fakeFeishu();
    const roster = schedule();
    let sheet = { ...binding, workspace: api.drive.workspace };
    const log = importApi(api, roster);
    const controller = new AbortController();
    const run = signal => syncFeishuRoster({ config, roster, sheet, fetchImpl: api.fetchImpl, signal,
        saveSheet: async item => {
            sheet = JSON.parse(JSON.stringify(item));
            if (sheet.pending?.creating) controller.abort();
        } });
    await assert.rejects(run(controller.signal), { name: 'AbortError' });
    assert.equal(log.imports, 0);
    assert.equal(sheet.pending, undefined);
    assert.equal((await run()).sheetUrl, url);
    assert.equal(log.imports, 1);
});

for (const reinstalled of [false, true]) test('调整版式时新表已登记但原件行更新中断，' +
    (reinstalled ? '空白配置恢复' : '重试') + '沿用已转交的新表', async () => {
    const api = fakeFeishu();
    const roster = schedule();
    let sheet = await boundSheet(api, schedule('小东', 2));
    const log = importApi(api, roster, 'native2');
    const original = api.override;
    api.override = (endpoint, ...rest) => endpoint.endsWith('/batch_update') ?
        Response.json({ code: 99991672 }) : original(endpoint, ...rest);
    const run = () => syncFeishuRoster({ config, roster, fetchImpl: api.fetchImpl, sheet,
        saveSheet: async item => { sheet = JSON.parse(JSON.stringify(item)); } });
    await assert.rejects(run(), /权限/);
    assert.equal(sheet.pending.sheetToken, 'native2');
    assert.equal([...api.records.values()].find(row => row.岗位 === '原件').原始排班, url);
    api.override = original;
    if (reinstalled) sheet = { ...binding, workspace: api.drive.workspace };
    const result = await run();
    assert.equal(result.sheetUrl, 'https://example.feishu.cn/sheets/native2');
    assert.equal(sheet.sheetToken, 'native2');
    assert.equal(sheet.pending, undefined);
    assert.equal([...api.records.values()].find(row => row.岗位 === '原件').原始排班, result.sheetUrl);
    assert.equal(log.imports, 1);
    assert.equal(log.transfers, 1);
    assert.deepEqual(api.drive.writes, ['w-assistant-v1-sheet-2.json']);
});

test('已受理的导入遇到停止先保存任务凭据，重启核对凭据后再取结果', async () => {
    const api = fakeFeishu();
    const roster = schedule();
    let sheet = { ...binding, workspace: api.drive.workspace };
    const log = importApi(api, roster);
    const controller = new AbortController();
    const original = api.override;
    api.override = (path, ...args) => {
        const response = original(path, ...args);
        if (path.endsWith('/import_tasks')) controller.abort();
        return response;
    };
    const run = signal => syncFeishuRoster({ config, roster, fetchImpl: api.fetchImpl, sheet, signal,
        saveSheet: async item => { sheet = JSON.parse(JSON.stringify(item)); } });
    await assert.rejects(run(controller.signal), { name: 'AbortError' });
    assert.equal(sheet.pending?.ticket, 'testTicket');
    assert.equal(log.transfers, 0);
    const saved = sheet;
    sheet = { ...saved, pending: { ...saved.pending, ticket: 'anotherTicket' } };
    await assert.rejects(run(), /导入记录|绑定/);
    sheet = saved;
    api.drive.add('sheet', 'native1', '直播间排班表');
    assert.equal((await run()).sheetUrl, url);
    assert.equal(log.imports, 1);
    assert.equal(log.transfers, 1);
});

test('所有权已转移时重试只做核对，不能把已转交的文件再次分享或转走', async () => {
    const request = async path => {
        if (path.endsWith('/metas/batch_query')) return { data: { metas: [{ doc_token: 'demo', owner_id: ownerId }] } };
        if (path.endsWith('/members?type=bitable')) return { data: { items: [
            { member_id: ownerId, perm: 'full_access' }, { member_id: config.appId, perm: 'edit' }
        ] } };
        assert.fail(path);
    };
    await transferCreatedDocument(request, 'bitable', 'demo', binding);
    await assert.rejects(transferCreatedDocument(request, 'bitable', 'demo', { ...binding, ownerId: 'ou_wrong_person' }), /所有者/);
});

test('按已核对的应用 Open ID 识别新表所有者及转交后编辑权限，拒绝其他协作者', async () => {
    const appOpenId = 'ou_verified_application';
    const target = { ...binding, workspace: { appOpenId } };
    let current = appOpenId, editor = appOpenId;
    const request = async path => {
        if (path.endsWith('/metas/batch_query')) return { data: { metas: [{ doc_token: 'demo', owner_id: current }] } };
        if (path.endsWith('/members?type=sheet')) return { data: { items: [
            { member_id: editor, member_type: 'openid', perm: current === ownerId ? 'edit' : 'full_access' },
            { member_id: ownerId, member_type: 'openid', perm: current === ownerId ? 'full_access' : 'edit' }
        ] } };
        if (path.endsWith('/public?type=sheet')) return {};
        if (path.includes('/transfer_owner?')) {
            current = ownerId;
            return {};
        }
        assert.fail(path);
    };
    await assertAppOwned(request, 'sheet', 'demo', target);
    await transferCreatedDocument(request, 'sheet', 'demo', target, true);
    assert.equal(current, ownerId);
    editor = 'ou_other_collaborator';
    await assert.rejects(transferCreatedDocument(request, 'sheet', 'demo', target), /权限/);
    current = editor;
    await assert.rejects(assertAppOwned(request, 'sheet', 'demo', target), /所有者/);
    await assert.rejects(assertAppOwned(request, 'sheet', 'demo', { ...binding, workspace: { appOpenId: ownerId } }),
        /所有者|应用/);
});

test('新建表允许接收人继承文件夹只读权限，转交后留在原目录且不能继续初始化', async () => {
    let transferred = false, granted = false;
    const request = async (path, body) => {
        if (path.endsWith('/metas/batch_query')) return { data: { metas: [
            { doc_token: 'demo', owner_id: transferred ? ownerId : 'ou_application_account' }
        ] } };
        if (path.startsWith('/drive/v1/permissions/demo/members?type=bitable')) {
            if (body) {
                assert.equal(body.member_id, ownerId);
                assert.equal(body.perm, 'edit');
                granted = true;
            }
            return { data: { items: [
                { member_id: config.appId, member_type: 'appid', perm: transferred ? 'edit' : 'full_access' },
                { member_id: ownerId, member_type: 'openid', perm: transferred ? 'full_access' : 'view' }
            ] } };
        }
        if (path.endsWith('/public?type=bitable')) return {};
        if (path.includes('/transfer_owner?')) {
            assert.ok(granted);
            assert.equal(new URL(path, 'https://open.feishu.cn').searchParams.get('stay_put'), 'true');
            transferred = true;
            return {};
        }
        assert.fail(path);
    };
    await transferCreatedDocument(request, 'bitable', 'demo', binding, true);
    assert.ok(transferred);
    await assert.rejects(assertAppOwned(request, 'bitable', 'demo', binding), /所有者/);
});

test('续建排班子表前只允许应用拥有文档，协作者信息延迟可重试', async () => {
    let reads = 0;
    const request = async path => {
        if (path.endsWith('/metas/batch_query')) return { data: { metas: [
            { doc_token: 'demo', owner_id: 'ou_application_account' }
        ] } };
        if (path.endsWith('/members?type=bitable')) return { data: { items: reads++ ? [
            { member_id: config.appId, member_type: 'appid', perm: 'full_access' },
            { member_id: ownerId, member_type: 'openid', perm: 'view' }
        ] : [] } };
        assert.fail(path);
    };
    await assertAppOwned(request, 'bitable', 'demo', binding);
    assert.equal(reads, 2);
});

test('电子表格先完成但多维表格失败，重启后下载又有改班仍能追上最新版', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-feishu-recovery-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const settings = { directory: dir, connectionConfig: async () => config, read: async () => ({
        appId: config.appId, hasAppSecret: true, resources: [{ ...config, id: 'current' }]
    }) };
    const before = schedule();
    const api = fakeFeishu();
    await fs.writeFile(path.join(dir, 'feishu-roster-sheet.json'), JSON.stringify(await boundSheet(api, before)));
    const updates = sheetApi(api);
    const override = api.override;
    api.override = (endpoint, body) => endpoint.endsWith('/batch_update') ?
        Response.json({ code: 99991672 }) : override(endpoint, body);
    const run = async person => {
        await fs.writeFile(path.join(dir, filename), schedule(person).bytes);
        const service = new FeishuSync({ settings, dataDir: dir, fetchImpl: api.fetchImpl });
        await service.start(true);
        await service.operation;
        return service.view();
    };
    assert.equal((await run('小北')).state, 'failed');
    assert.equal(updates.length, 1);
    const restarted = new FeishuSync({ settings, dataDir: dir, fetchImpl: api.fetchImpl });
    const pending = await restarted.view();
    assert.equal(pending.canRetry, true);
    assert.match(pending.message, /未完成/);
    api.override = override;
    const result = await run('小南');
    assert.equal(result.state, 'completed', result.message);
    assert.equal(updates.length, 2);
    assert.equal([...api.records.values()].find(r => r.岗位 === '主播').人员, '小南');
});

test('无冻结视图和相同样式的富文本改班保留链接与分段字体', async () => {
    const ExcelJS = require('exceljs/dist/exceljs.min.js');
    const rich = async person => {
        const book = new ExcelJS.Workbook();
        const tab = book.addWorksheet('排班');
        tab.addRows([['日期', '2026-12-05'], ['直播号', 'chikoku鞋类旗舰店'], ['时间', '主播', '中控']]);
        tab.getCell('B4').value = { richText: [
            { text: person, font: { bold: true, color: { argb: 'FF008800' } } }, { text: '\n9:00-12:30' }
        ] };
        const bytes = Buffer.from(await book.xlsx.writeBuffer());
        return { bytes, hash: createHash('sha256').update(bytes).digest('hex') };
    };
    const api = fakeFeishu();
    const previous = await rich('小东');
    const opts = { config, fetchImpl: api.fetchImpl };
    const sheet = await boundSheet(api, previous);
    const updates = sheetApi(api);
    const result = await syncFeishuRoster({ ...opts, roster: await rich('小北'), sheet,
        saveSheet: async () => {} });
    assert.equal(result.sheetUrl, url);
    const value = updates[0].values[0][0];
    assert.equal(value[0].text, '小北');
    assert.equal(value[0].segmentStyle.bold, true);
    assert.equal(value[0].segmentStyle.foreColor, '#008800');
});

test('停止飞书同步同时清空排队的下一份排班', async () => {
    const service = new FeishuSync({ settings: { directory: os.tmpdir(), read: async () => ({ resources: [] }) } });
    const jobs = [];
    service.execute = async (_dest, job, controller, data) => {
        service.job = job;
        jobs.push(data);
        if (data === 'first') await new Promise((resolve, reject) => {
            controller.signal.addEventListener('abort', () => reject(controller.signal.reason));
        });
    };
    service.fromPerformance('first');
    service.fromPerformance('second');
    const op = service.operation;
    await service.stop(service.job.id);
    await op;
    assert.deepEqual(jobs, ['first']);
});
