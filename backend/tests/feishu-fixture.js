const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const XLSX = require('xlsx-js-style/dist/xlsx.bundle.js');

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

function fakeFeishu() {
    const table = '/bitable/v1/apps/sampleBase/tables/sampleTable';
    const records = new Map();
    const files = new Map();
    const writes = [];
    let sequence = 0;
    const ok = data => Response.json({ code: 0, data });
    const api = { records, files, writes, fetchImpl };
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
        assert.equal(headers.Authorization, 'Bearer test-token');
        if (api.override) {
            const response = await api.override(endpoint, body, signal);
            if (response) return response;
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

module.exports = { config, schedule, fakeFeishu };
