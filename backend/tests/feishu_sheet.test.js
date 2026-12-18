const test = require('node:test');
const assert = require('node:assert/strict');
const { config, schedule, fakeFeishu } = require('./feishu-fixture');
const { syncFeishuRoster } = require('../src/collector/feishu-base');
const { transferCreatedDocument } = require('../src/collector/feishu-sheet');
const { FeishuSync } = require('../src/collector/feishu-sync');
const { filename } = require('../src/collector/dingtalk-roster');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const ownerId = 'ou_tested_personal_account';
const url = 'https://example.feishu.cn/sheets/native1';
const binding = { appId: config.appId, ownerId, sheetToken: 'native1', url };

function sheetApi(api, { current = '小东', failReadback = false, owner = ownerId } = {}) {
    const updates = [];
    const values = [['日期', '2026-12-05'], ['直播号', 'chikoku鞋类旗舰店'], ['时间', '主播', '中控'], ['', current + '\n9:00-12:30']];
    const ok = data => Response.json({ code: 0, data });
    api.override = (endpoint, body) => {
        if (endpoint.endsWith('/metas/batch_query')) return ok({ metas: [{ doc_token: 'native1', owner_id: owner }] });
        if (endpoint.endsWith('/members')) return ok({ items: [
            { member_id: config.appId, perm: 'edit' }, { member_id: ownerId, perm: 'full_access' }
        ] });
        if (endpoint.endsWith('/sheets/query')) return ok({ sheets: [{
            title: '排班', index: 0, sheet_id: 'month', grid_properties: { column_count: 3, row_count: 200 }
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

test('普通改班沿用原电子表格，更新单元格与原件行链接，重复同步只读', async () => {
    const api = fakeFeishu();
    const before = schedule();
    const next = schedule('小北');
    const opts = { config, fetchImpl: api.fetchImpl };
    await syncFeishuRoster({ ...opts, roster: before });
    let sheet = { ...binding, hash: before.hash };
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
        await syncFeishuRoster(opts);
        api.writes.length = 0;
        const updates = sheetApi(api, options);
        const sheet = { ...binding, hash: roster.hash, url: options.url || url };
        await assert.rejects(syncFeishuRoster({ ...opts, sheet, roster: schedule('小北'), saveSheet: assert.fail }), /电子表格|所有者|绑定/);
        assert.deepEqual(api.writes, []);
        if (!options.failReadback) assert.deepEqual(updates, []);
    }
});

test('首次导入记录任务，失败续传不重复建表，转交本人并校验应用只保留编辑', async () => {
    const api = fakeFeishu();
    const roster = schedule();
    let state = { ownerId, appId: config.appId };
    sheetApi(api);
    const base = api.override;
    let imports = 0, transfers = 0, restricted = false, shared = false;
    api.override = (endpoint, body) => {
        if (endpoint.endsWith('/upload_all') && body.get('parent_type') === 'ccm_import_open') {
            assert.equal(body.get('size'), String(roster.bytes.length));
            return Response.json({ code: 0, data: { file_token: 'up' } });
        }
        if (endpoint.endsWith('/import_tasks')) {
            imports++;
            return Response.json({ code: 0, data: { ticket: 'testTicket' } });
        }
        if (endpoint.endsWith('/import_tasks/testTicket')) return Response.json({ code: 0, data: {
            result: { job_status: 0, token: 'native1', url }
        } });
        if (endpoint.endsWith('/metas/batch_query') && !transfers) return Response.json({ code: 0,
            data: { metas: [{ owner_id: config.appId, doc_token: 'native1' }] } });
        if (endpoint.endsWith('/public')) {
            assert.deepEqual(JSON.parse(body), { external_access_entity: 'closed', link_share_entity: 'closed' });
            if (!restricted) {
                restricted = true;
                return Response.json({ code: 99991672 });
            }
            return Response.json({ code: 0, data: {} });
        }
        if (endpoint.endsWith('/members') && !transfers) {
            if (body) {
                shared = JSON.parse(body).member_id === ownerId;
                return Response.json({ code: 0, data: {} });
            }
            return Response.json({ code: 0, data: { items: [{ member_id: config.appId, perm: 'full_access' }] } });
        }
        if (endpoint.endsWith('/transfer_owner')) {
            assert.ok(shared && restricted);
            assert.deepEqual(JSON.parse(body), { member_type: 'openid', member_id: ownerId });
            transfers++;
            return Response.json({ code: 0, data: {} });
        }
        return base(endpoint, body);
    };
    const run = () => syncFeishuRoster({ config, roster, fetchImpl: api.fetchImpl, sheet: state,
        saveSheet: async item => { state = item; } });
    await assert.rejects(run(), /权限/);
    assert.equal(api.records.size, 0);
    assert.equal((await run()).sheetUrl, url);
    assert.equal((await run()).sheetUrl, url);
    assert.equal(imports, 1);
    assert.equal(transfers, 1);
    assert.equal(state.ownerId, ownerId);
    assert.equal(state.hash, roster.hash);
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

test('电子表格先完成但多维表格失败，重启后下载又有改班仍能追上最新版', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-feishu-recovery-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const key = createHash('sha256').update([config.appId, config.appToken, config.tableId].join('/')).digest('hex');
    const settings = { directory: dir, connectionConfig: async () => config, read: async () => ({
        appId: config.appId, hasAppSecret: true, resources: [{ ...config, id: 'ai-data-roster' }]
    }) };
    const before = schedule();
    await fs.writeFile(path.join(dir, 'feishu-roster-sheet.json'), JSON.stringify({ ...binding, key, hash: before.hash }));
    const api = fakeFeishu();
    await syncFeishuRoster({ config, roster: before, fetchImpl: api.fetchImpl });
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
    await syncFeishuRoster({ ...opts, roster: previous });
    const updates = sheetApi(api);
    const result = await syncFeishuRoster({ ...opts, roster: await rich('小北'), sheet: { ...binding, hash: previous.hash },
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
