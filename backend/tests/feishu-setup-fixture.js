const assert = require('node:assert/strict');
const { config, fakeFeishu } = require('./feishu-fixture');
const { fakeDrive } = require('./feishu-drive-fixture');

function setupApi(suffix = '') {
    const api = fakeFeishu();
    const appId = config.appId + suffix;
    const appToken = config.appToken + suffix;
    const tableId = config.tableId + suffix;
    const appSecret = config.appSecret + suffix;
    const ownerId = 'ou_example_personal_owner' + suffix;
    const drive = fakeDrive({ appId, ownerId, appSecret });
    const personal = fakeDrive({ appId: ownerId, ownerId, appSecret, root: 'nodPersonalRoot' });
    Object.assign(personal.workspace, { folderToken: 'fldPersonal', folderUrl: 'https://example.feishu.cn/drive/folder/fldPersonal' });
    function seedFolder() {
        const folder = personal.add('folder', personal.workspace.folderToken, '小助手同步', personal.root);
        folder.url = personal.workspace.folderUrl;
        return folder;
    }
    const base = '/bitable/v1/apps/' + appToken;
    const ok = data => Response.json({ code: 0, data });
    const forbidden = () => Response.json({ code: 99991672 });
    const tables = [{ name: '数据表', table_id: 'defaultTable' }];
    const owners = new Map();
    const editors = new Set();
    const restricted = new Set();
    const original = api.fetchImpl;
    const values = [['日期', '2026-12-05'], ['直播号', 'chikoku鞋类旗舰店'], ['时间', '主播', '中控'], ['', '小东\n9:00-12:30']];
    return Object.assign(api, {
        appId, appSecret, appToken, tableId, ownerId, owners, tables, values, restricted, drive,
        created: 0, imported: 0, fields: [], defaultRows: [], requests: [],
        personal, seedFolder, driveScans: 0, driveOwner: ownerId,
        async fetchImpl(url, options) {
            const { method, body, headers } = options;
            const u = new URL(url);
            if (url === 'https://accounts.feishu.cn/oauth/v1/device_authorization') {
                api.driveScans++;
                return Response.json({ device_code: 'personal-code', expires_in: 90, interval: 1,
                    verification_uri_complete: 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=SAMPLE' });
            }
            if (url === 'https://accounts.feishu.cn/oauth/v3/token') {
                await api.driveApproval;
                return Response.json({ access_token: 'personal-token', refresh_token: 'refresh-private', expires_in: 7200 });
            }
            assert.equal(u.origin, 'https://open.feishu.cn');
            const route = u.pathname.slice('/open-apis'.length);
            api.requests.push([method, route]);
            if (route === '/auth/v3/tenant_access_token/internal') {
                assert.deepEqual(JSON.parse(body), { app_id: appId, app_secret: appSecret });
                return Response.json({ code: 0, tenant_access_token: 'test-token' });
            }
            const user = headers.Authorization === 'Bearer personal-token';
            const files = user ? personal : drive;
            if (!user) assert.equal(headers.Authorization, 'Bearer test-token');
            if (route === '/authen/v1/user_info') {
                assert.ok(user);
                return ok({ open_id: api.driveOwner });
            }
            const item = await files.handle(url, options);
            if (item) return item;
            if (route === '/application/v6/applications/' + appId) {
                assert.ok(!user);
                assert.equal(method, 'GET');
                assert.equal(u.searchParams.get('user_id_type'), 'open_id');
                assert.equal(u.searchParams.get('lang'), 'zh_cn');
                if (api.noPermission) return forbidden();
                return ok({ app: { app_id: appId, app_name: '排班助手' + suffix, creator_id: 'ou_wrong_creator', scopes: api.scopes,
                    owner: { owner_id: api.ownerId, type: 2, name: '', email: 'private@example.com', phone: '123456789' } } });
            }
            assert.equal(user, api.driveScans > 0);
            if (route === '/bitable/v1/apps') {
                assert.deepEqual(JSON.parse(body), { name: '直播间排班表', time_zone: 'Asia/Shanghai',
                    folder_token: files.workspace.folderToken });
                api.created++;
                if (api.uncertain) throw new Error('response lost');
                if (api.createError) return Response.json({ code: api.createError });
                files.add('bitable', appToken, '直播间排班表').url = 'https://example.feishu.cn/base/' + appToken;
                if (user) owners.set(appToken, ownerId);
                return ok({ app: { app_token: appToken, default_table_id: 'defaultTable',
                    url: 'https://example.feishu.cn/base/' + appToken } });
            }
            if (route === base) return ok({ app: { app_token: appToken, name: '直播间排班表' } });
            if (route === base + '/tables') {
                if (method === 'GET') return ok({ items: tables, has_more: false });
                const { table } = JSON.parse(body);
                assert.equal(table.name, '直播间排班表');
                api.fields = table.fields;
                tables.push({ name: table.name, table_id: tableId });
                return ok({ table_id: tableId });
            }
            if (route === base + '/tables/defaultTable/records') return ok({ items: api.defaultRows, has_more: false });
            if (route === base + '/tables/defaultTable' && method === 'DELETE') {
                tables.splice(tables.findIndex(t => t.table_id === 'defaultTable'), 1);
                return ok({});
            }
            if (route === base + '/tables/' + tableId + '/fields') {
                return ok({ items: api.badFields ? api.fields.slice(1) : api.fields, has_more: false });
            }
            if (route.endsWith('/metas/batch_query')) {
                const token = JSON.parse(body).request_docs[0].doc_token;
                return ok({ metas: [{ doc_token: token, owner_id: owners.get(token) || appId }] });
            }
            if (route.includes('/permissions/')) {
                const token = route.split('/')[4];
                assert.ok([appToken, 'native1'].includes(token));
                if (route.endsWith('/public')) {
                    assert.deepEqual(JSON.parse(body), { external_access_entity: 'closed', link_share_entity: 'closed' });
                    if (user && api.failRestrict) return forbidden();
                    restricted.add(token);
                    return ok({});
                }
                if (route.endsWith('/members')) {
                    if (method === 'POST') {
                        assert.equal(JSON.parse(body).member_id, ownerId);
                        editors.add(token);
                        return ok({});
                    }
                    return ok({ items: owners.has(token) ? [
                        { member_id: ownerId, perm: 'full_access' }, { member_id: appId, perm: 'edit' }
                    ] : editors.has(token) ? [{ member_id: ownerId, perm: 'edit' }] : [] });
                }
                if (route.endsWith('/transfer_owner')) {
                    assert.ok(editors.has(token) && restricted.has(token));
                    assert.equal(u.searchParams.get('old_owner_perm'), 'edit');
                    assert.equal(u.searchParams.get('stay_put'), 'true');
                    assert.equal(JSON.parse(body).member_id, ownerId);
                    if (api.failTransfer) return forbidden();
                    owners.set(token, ownerId);
                    return ok({});
                }
            }
            if (route.endsWith('/upload_all') && body.get('parent_type') === 'ccm_import_open') {
                return ok({ file_token: 'importedFile' });
            }
            if (route.endsWith('/import_tasks')) {
                assert.deepEqual(JSON.parse(body).point, { mount_type: 1, mount_key: files.workspace.folderToken });
                api.imported++;
                return ok({ ticket: 'sheetImport' });
            }
            if (route.endsWith('/import_tasks/sheetImport')) {
                files.add('sheet', 'native1', '直播间排班表').url = 'https://example.feishu.cn/sheets/native1';
                if (user) owners.set('native1', ownerId);
                return ok({ result: { job_status: 0, token: 'native1', url: 'https://example.feishu.cn/sheets/native1' } });
            }
            if (route.endsWith('/sheets/query')) return ok({ sheets: [{
                title: '排班', index: 0, sheet_id: 'month', grid_properties: { column_count: 3, row_count: 200 }
            }] });
            if (route.includes('/values/')) return ok({ valueRange: { values } });
            if (route.endsWith('/values_batch_update')) {
                const { valueRanges } = JSON.parse(body);
                values[3][1] = valueRanges[0].values[0][0];
                return ok({ responses: valueRanges.map(() => ({ updatedCells: 1 })) });
            }
            api.businessAuth = user ? 'Bearer personal-token' : 'Bearer test-token';
            return original(url, options);
        }
    });
}

module.exports = { setupApi };
