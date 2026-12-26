const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { config, schedule, fakeFeishu } = require('./feishu-fixture');
const { syncFeishuRoster, connectFeishu } = require('../src/collector/feishu-base');

function bindingFor(api, { appId, appToken, tableId } = config) {
    const key = createHash('sha256').update([appId, appToken, tableId].join('/')).digest('hex');
    return { version: 2, appId, ownerId: 'ou_verified_owner', key, baseToken: appToken, workspace: api.drive.workspace };
}

function sync(api, roster) {
    return syncFeishuRoster({ config, roster, binding: bindingFor(api), fetchImpl: api.fetchImpl });
}

test('只有个人授权缺失、失效或被撤销才提示重新扫码，读写和锁异常提示稍后重试', async () => {
    const binding = { ownerId: 'ou_verified_owner', workspace: { personalRoot: 'personalRoot' } };
    const auth = async () => Response.json({ code: 0, tenant_access_token: 'app-token' });
    for (const code of ['', 'expired_token', 'invalid_grant', 'access_denied', 'invalid_scope',
        'registration_failed', 'EACCES', 'EBUSY', 'ENOSPC', undefined]) {
        const settings = { async driveAccess() {
            if (code === '') return '';
            throw Object.assign(new Error('private-error'), { code });
        } };
        await assert.rejects(connectFeishu(config, auth, undefined, settings, binding), error => {
            assert.doesNotMatch(error.message, /private-error/);
            if (['', 'expired_token', 'invalid_grant', 'access_denied', 'invalid_scope'].includes(code)) {
                assert.match(error.message, /重新扫码/);
            } else {
                assert.match(error.message, /重试/);
                assert.doesNotMatch(error.message, /解除|失效|扫码/);
            }
            return true;
        });
    }
});

test('只有应用凭据和表格地址不能同步排班', async () => {
    const api = fakeFeishu();
    await assert.rejects(syncFeishuRoster({ config, roster: schedule(), fetchImpl: api.fetchImpl }), /绑定/);
    assert.deepEqual(api.writes, []);
    assert.equal(api.files.size, 0);
});

test('排班同步先核对已登记的应用、目录和子表，再访问多维表格', async () => {
    const roster = schedule();
    for (const changes of [{ appToken: 'otherBase' }, { tableId: 'otherTable' }, { key: 'foreign' },
        { workspace: null }, { moved: true }]) {
        const api = fakeFeishu();
        const target = { ...config, ...changes };
        if (changes.moved) api.drive.files.delete(config.appToken);
        const sheet = { ...bindingFor(api, target), ...changes };
        const reads = [];
        api.override = endpoint => {
            if (endpoint.startsWith('/bitable/') || endpoint.endsWith('/metas/batch_query')) reads.push(endpoint);
        };
        await assert.rejects(syncFeishuRoster({ config: target, roster, fetchImpl: api.fetchImpl, sheet, saveSheet: assert.fail }),
            /绑定|目录|文件夹|移|核对|排班/);
        assert.deepEqual(reads, []);
        assert.deepEqual(api.writes, []);
        assert.deepEqual(api.drive.writes, []);
    }
});

test('多维表格移出目录时停止下一批写入，不上传原件', async () => {
    const api = fakeFeishu();
    api.override = path => {
        if (path.endsWith('/batch_create')) api.drive.files.get(config.appToken).parent_token = api.drive.root;
    };
    await assert.rejects(sync(api, schedule('小东', 501)), /文件夹|目录|移动/);
    assert.deepEqual(api.writes, [['create', 500]]);
    assert.equal(api.files.size, 0);
});

test('分批写入并逐页校验，重复同步不再上传或写入，更新保留人工记录和备注', async () => {
    const api = fakeFeishu();
    api.records.set('manual', { 人员: '手工', 备注: '保留' });
    const original = schedule('小甲', 505);
    const first = await sync(api, original);
    assert.equal(first.shifts, 505);
    assert.equal(first.sheets, 1);
    assert.deepEqual(api.files.get('file1'), original.bytes);
    assert.equal(api.records.size, 507);
    assert.ok(api.writes.length >= 2);
    api.writes.length = 0;
    await sync(api, original);
    assert.equal(api.files.size, 1);
    assert.deepEqual(api.writes, []);
    const id = [...api.records].find(([, fields]) => fields.单元格 === 'B4')[0];
    api.records.get(id).备注 = '手填保留';
    await sync(api, schedule('小乙', 504));
    assert.equal(api.records.get(id).人员, '小乙');
    assert.equal(api.records.get(id).备注, '手填保留');
    assert.equal(api.records.get('manual').人员, '手工');
    assert.equal(api.records.size, 506);
    assert.equal(api.files.size, 2);
    assert.ok(api.writes.some(([action, n]) => action === 'delete' && n === 1));
});

test('拒绝不匹配的子表、字段、历史表缺失和不完整的分页，错误不回显凭证或排班', async () => {
    const api = fakeFeishu();
    const roster = schedule();
    for (const path of ['/tables', '/fields', '/records']) {
        api.override = endpoint => endpoint.endsWith(path) && Response.json({
            code: 0, data: { items: [], has_more: path === '/records' }
        });
        await assert.rejects(sync(api, roster), /表|字段|分页/);
    }
    api.override = () => Response.json({ code: 99991672, msg: 'test-secret 小东' });
    await assert.rejects(sync(api, roster), err => /权限/.test(err.message) && !/secret|小东/.test(err.message));
    api.override = null;
    api.records.set('old', { 同步标识: 'wa:shift:去年!C5#1', 工作表: '去年', 单元格: 'C5' });
    await assert.rejects(sync(api, roster), /缺少|缺失/);
    assert.equal(api.records.size, 1);
    assert.equal(api.files.size, 0);
    assert.deepEqual(api.writes, []);
});

test('批次中断后重新对账，无重复班次，原件读取不一致时不能报告成功', async () => {
    const api = fakeFeishu();
    const roster = schedule('小东', 502);
    let batch = 0;
    api.override = path => path.endsWith('batch_create') && ++batch === 2 && Response.json({ code: 1254103 });
    await assert.rejects(sync(api, roster), /上限/);
    assert.ok(api.records.size > 0);
    api.override = path => path.startsWith('/drive/v1/medias/') && path.endsWith('/download') && new Response('damaged');
    await assert.rejects(sync(api, roster), /原件|附件/);
    api.override = null;
    await sync(api, roster);
    assert.equal(api.records.size, 503);
    assert.equal(new Set([...api.records.values()].map(row => row.同步标识)).size, 503);
});

test('飞书回读不一致时保留待移除的班次，并阻止错误的附件覆盖', async () => {
    const api = fakeFeishu();
    await sync(api, schedule('小东', 2));
    const old = [...api.records.values()].find(row => row.岗位 === '原件').附件;
    api.override = path => {
        if (path.endsWith('/records') && [...api.records.values()].some(row => row.人员 === '小北')) {
            for (const row of api.records.values()) if (row.人员 === '小北') row.人员 = '小南';
        }
    };
    await assert.rejects(sync(api, schedule('小北')), /核对|校验/);
    assert.equal(api.records.size, 3);
    assert.deepEqual([...api.records.values()].find(row => row.岗位 === '原件').附件, old);
});

test('写入期间新增手工备注的旧班次不能被删除', async () => {
    const api = fakeFeishu();
    await sync(api, schedule('小东', 2));
    const stale = [...api.records].find(([, row]) => row.单元格 === 'B5')[0];
    let reads = 0;
    api.override = path => {
        if (path.endsWith('/records') && ++reads === 2) api.records.get(stale).备注 = '新增手填';
    };
    await assert.rejects(sync(api, schedule('小北')), /变更|手工/);
    assert.equal(api.records.get(stale).备注, '新增手填');
});

test('附件上传成功但原件行没有更新时保留旧班次', async () => {
    const api = fakeFeishu();
    await sync(api, schedule('小东', 2));
    const original = [...api.records].find(([, row]) => row.岗位 === '原件');
    api.override = (path, body) => {
        if (path.endsWith('/batch_update') && JSON.parse(body).records[0].fields.岗位 === '原件') {
            return Response.json({ code: 0, data: { records: [{ record_id: original[0], fields: original[1] }] } });
        }
    };
    await assert.rejects(sync(api, schedule('小北')), /原件/);
    assert.equal(api.records.size, 3);
});

test('多维表格改名仍按已绑定的原表同步，同名异表不能写入', async () => {
    const api = fakeFeishu();
    const roster = schedule();
    const metadata = (name, app_token) => path => path === '/bitable/v1/apps/sampleBase' &&
        Response.json({ code: 0, data: { app: { name, app_token } } });
    api.override = metadata('直播间排班表', config.appToken);
    assert.equal((await sync(api, roster)).shifts, 1);
    api.writes.length = 0;
    api.override = metadata('排班归档', config.appToken);
    await sync(api, roster);
    api.override = metadata('直播间排班表', 'otherBase');
    await assert.rejects(sync(api, roster), /绑定/);
    assert.deepEqual(api.writes, []);
});
