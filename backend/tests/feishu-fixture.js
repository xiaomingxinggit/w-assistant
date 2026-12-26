const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const XLSX = require('xlsx-js-style/dist/xlsx.bundle.js');
const { fakeDrive } = require('./feishu-drive-fixture');

const config = {
    appId: 'cli_example', appSecret: 'test-secret', appToken: 'sampleBase',
    tableId: 'sampleTable', documentUrl: 'https://example.feishu.cn/base/sampleBase'
};

function schedule(person = '小东', count = 1) {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        ['日期', '2026-12-05'], ['直播号', 'chikoku鞋类旗舰店'], ['时间', '主播', '中控'],
        ...Array.from({ length: count }, () => ['', person + '\r\n9:00-12:30'])
    ]), '排班');
    const bytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
    return { bytes, hash: createHash('sha256').update(bytes).digest('hex') };
}

async function mockBoundRoster(server, api, bytes) {
    const { appId, appSecret, ...resource } = config;
    const { appToken, tableId } = resource;
    server.settings.read = async () => ({ appId, hasAppSecret: true,
        resources: [{ id: 'other', tableId: 'unrelated' }, { id: 'current', ...resource }] });
    server.settings.connectionConfig = async draft => ({ appId, appSecret, ...draft });
    const book = XLSX.read(Buffer.from(bytes));
    const title = book.SheetNames[0];
    const ownerId = 'ou_verified_owner';
    api.sheet = { title, ownerId, values: XLSX.utils.sheet_to_json(book.Sheets[title], { header: 1, defval: '' }) };
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (!api.drive.files.has('abc')) api.drive.seedSheet({ sheetToken: 'abc', url: 'https://example.feishu.cn/sheets/abc', hash });
    const file = server.feishuSync.binding;
    const key = createHash('sha256').update([appId, appToken, tableId].join('/')).digest('hex');
    if (!await fs.stat(file).catch(() => false)) await fs.writeFile(file, JSON.stringify({
        version: 2, appId, ownerId, key, workspace: api.drive.workspace, baseToken: appToken,
        sheetToken: 'abc', url: 'https://example.feishu.cn/sheets/abc', hash
    }));
}

function fakeFeishu() {
    const table = '/bitable/v1/apps/sampleBase/tables/sampleTable';
    const records = new Map();
    const files = new Map();
    const writes = [];
    let sequence = 0;
    const ok = data => Response.json({ code: 0, data });
    const drive = fakeDrive({ ...config, ownerId: 'ou_verified_owner', roster: {
        appToken: config.appToken, tableId: config.tableId, url: config.documentUrl
    } });
    const api = { records, files, writes, fetchImpl, drive };
    async function fetchImpl(url, { method, signal, headers, body, redirect }) {
        signal.throwIfAborted();
        const { origin, pathname, searchParams } = new URL(url);
        assert.equal(origin, 'https://open.feishu.cn');
        assert.equal(redirect, 'error');
        const endpoint = pathname.slice('/open-apis'.length);
        if (endpoint === '/auth/v3/tenant_access_token/internal') {
            assert.deepEqual(JSON.parse(body), { app_id: config.appId, app_secret: config.appSecret });
            return Response.json({ code: 0, tenant_access_token: 'test-token' });
        }
        assert.equal(headers.Authorization, api.businessAuth || 'Bearer test-token');
        if (api.override) {
            const response = await api.override(endpoint, body, signal, searchParams);
            if (response) return response;
        }
        const item = await api.drive.handle(url, { method, body });
        if (item) return item;
        if (!api.sheet && endpoint.endsWith('/metas/batch_query') &&
            JSON.parse(body).request_docs[0].doc_token === config.appToken) {
            return ok({ metas: [{ doc_token: config.appToken, owner_id: 'ou_verified_owner' }] });
        }
        if (!api.sheet && endpoint.endsWith('/' + config.appToken + '/members')) return ok({ items: [
            { member_id: config.appId, perm: 'edit' }, { member_id: 'ou_verified_owner', perm: 'full_access' }
        ] });
        if (api.sheet) {
            const { ownerId, title, values } = api.sheet;
            if (endpoint.endsWith('/metas/batch_query')) return ok({ metas: [
                { doc_token: JSON.parse(body).request_docs[0].doc_token, owner_id: ownerId }
            ] });
            if (endpoint.endsWith('/members')) return ok({ items: [
                { member_id: config.appId, perm: 'edit' }, { member_id: ownerId, perm: 'full_access' }
            ] });
            if (endpoint.endsWith('/sheets/query')) return ok({ sheets: [{ sheet_id: 'feb', title, index: 0 }] });
            if (endpoint.includes('/values/')) return ok({ valueRange: { values } });
        }
        if (endpoint === '/bitable/v1/apps/sampleBase') return ok({ app: { app_token: 'sampleBase', name: '直播间排班表' } });
        if (endpoint === '/bitable/v1/apps/sampleBase/tables') {
            return ok({ items: [{ table_id: config.tableId, name: '直播间排班表' }], has_more: false });
        }
        if (endpoint === table + '/fields') {
            const types = { 人员: 1, 岗位: 3, 日期: 5, 附件: 17, 店铺: 1, 时段: 1, 工时: 2, 工作表: 1, 单元格: 1, 原始排班: 1, 同步标识: 1 };
            return ok({ items: Object.entries(types).map(([field_name, type]) => ({ field_name, type })), has_more: false });
        }
        if (endpoint === '/drive/v1/medias/upload_all') {
            assert.equal(body.get('parent_node'), config.appToken);
            assert.equal(body.get('parent_type'), 'bitable_file');
            assert.equal(body.get('file_name'), '全新直播间排班表.xlsx');
            assert.equal(body.get('size'), String(body.get('file').size));
            const token = 'file' + (files.size + 1);
            files.set(token, Buffer.from(await body.get('file').arrayBuffer()));
            return ok({ file_token: token });
        }
        if (endpoint.startsWith('/drive/v1/medias/') && endpoint.endsWith('/download')) {
            return new Response(files.get(endpoint.split('/')[4]));
        }
        if (endpoint === table + '/records') {
            const offset = Number(searchParams.get('page_token'));
            const limit = Math.min(200, Number(searchParams.get('page_size')));
            const items = [...records].slice(offset, offset + limit).map(([record_id, fields]) => ({
                record_id, fields: fields.工时 ? { ...fields, 工时: String(fields.工时) } : fields
            }));
            return ok({ items, total: records.size, has_more: records.size > offset + limit, page_token: String(offset + limit) });
        }
        assert.equal(method, 'POST');
        assert.ok(endpoint.startsWith(table + '/records/batch_'));
        const action = endpoint.split('batch_')[1];
        const batch = JSON.parse(body).records;
        assert.ok(batch.length > 0 && batch.length <= 500);
        if (action === 'create') assert.match(searchParams.get('client_token'), /^[0-9a-f-]{36}$/i);
        writes.push([action, batch.length]);
        const saved = batch.map(item => {
            if (action === 'delete') return { record_id: item, deleted: records.delete(item) };
            const record_id = item.record_id ?? 'rec' + ++sequence;
            records.set(record_id, { ...records.get(record_id), ...item.fields });
            return { record_id, fields: records.get(record_id) };
        });
        return ok({ records: saved });
    }
    return api;
}

module.exports = { config, schedule, fakeFeishu, mockBoundRoster };
