const assert = require('node:assert/strict');
const test = require('node:test');
const { testFeishuConnection } = require('../src/collector/feishu-connection');

const settings = {
    appId: 'cli_example', appSecret: 'dummy&=secret', documentUrl: 'https://example.feishu.cn/base/base1?table=tbl1'
};
const token = { code: 0, access_token: 'synthetic-tenant-token' };
const api = 'https://open.feishu.cn/open-apis';

function fixture(...responses) {
    const calls = [];
    const fetchImpl = async (url, options) => {
        calls.push({ url, ...options });
        if (!responses.length) throw new Error('Unexpected fetch');
        const reply = responses.shift();
        return reply instanceof Response ? reply : Response.json(reply);
    };
    return { calls, fetchImpl };
}

test('authenticates draft credentials and reads one record from the requested table without returning it', async () => {
    const input = fixture(token, { code: 0, data: { items: [{ fields: { sensitive: 'synthetic-data' } }] } });
    const result = await testFeishuConnection(settings, input);
    assert.deepEqual(result, { ok: true, message: '连接成功，已读取表格记录。' });
    assert.equal(input.calls.length, 2);
    const [auth, records] = input.calls;
    assert.equal(auth.method, 'POST');
    assert.equal(auth.url, 'https://accounts.feishu.cn/oauth/v3/token');
    assert.equal(auth.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.deepEqual(Object.fromEntries(auth.body), {
        grant_type: 'client_credentials', client_id: settings.appId, client_secret: settings.appSecret
    });
    assert.equal(records.method, 'POST');
    assert.equal(records.url, api + '/bitable/v1/apps/base1/tables/tbl1/records/search?page_size=1');
    assert.equal(records.headers.Authorization, 'Bearer ' + token.access_token);
    assert.equal(records.body, '{}');
    for (const call of input.calls) {
        assert.equal(call.redirect, 'error');
        assert.ok(call.signal instanceof AbortSignal);
    }
});

test('resolves Wiki to the backing Base, discovers a data table, and accepts an empty record page', async () => {
    const input = fixture(token, { code: 0, data: { node: { obj_type: 'bitable', obj_token: 'baseWiki' } } },
        { code: 0, data: { items: [{ table_id: 'tblWiki' }] } }, { code: 0, data: { total: 0, has_more: false } });
    const result = await testFeishuConnection({ ...settings, documentUrl: 'https://example.feishu.cn/wiki/node1' }, input);
    assert.deepEqual(result, { ok: true, message: '连接成功，当前应用未读到记录。' });
    assert.deepEqual(input.calls.slice(1).map(call => call.url), [
        api + '/wiki/v2/spaces/get_node?token=node1',
        api + '/bitable/v1/apps/baseWiki/tables?page_size=1',
        api + '/bitable/v1/apps/baseWiki/tables/tblWiki/records/search?page_size=1'
    ]);
});

test('explicit table and base identifiers select the exact table without requiring discovery access', async () => {
    for (const link of [settings.documentUrl, 'https://example.feishu.cn/wiki/node1?table=tblOld', '']) {
        const input = fixture(token, { code: 0, data: { items: [] } });
        const result = await testFeishuConnection({ ...settings, documentUrl: link, appToken: 'baseOverride', tableId: 'tblOverride' }, input);
        assert.equal(result.ok, true);
        assert.equal(input.calls.length, 2);
        assert.equal(input.calls[1].url, api + '/bitable/v1/apps/baseOverride/tables/tblOverride/records/search?page_size=1');
    }
});

test('rejects incomplete, non-bitable and invalid resource settings without accessing an external URL', async () => {
    for (const overrides of [
        { appId: '' }, { appSecret: '' }, { documentUrl: '' },
        { documentUrl: 'https://other.test/base/abc' }, { documentUrl: 'https://user:pass@example.feishu.cn/base/abc' },
        { documentUrl: 'https://example.feishu.cn/docx/abc', appToken: 'base1' },
        { documentUrl: 'https://example.feishu.cn/base/abc?table=..%2Ftbl' }, { appToken: '../another' }
    ]) {
        const input = fixture();
        const result = await testFeishuConnection({ ...settings, ...overrides }, input);
        assert.equal(result.ok, false);
        assert.equal(input.calls.length, 0);
    }
});

test('does not report success until a record page is read, even when authentication or lookup succeeded', async () => {
    for (const [config, replies, message] of [
        [settings, [{ code: 0 }], /飞书返回/],
        [settings, [token, { code: 0, data: {} }], /飞书返回/],
        [settings, [token, { code: 0, data: { items: null, has_more: true, total: 5 } }], /飞书返回/],
        [{ ...settings, documentUrl: 'https://example.feishu.cn/base/abc' }, [token, { code: 0, data: { items: [] } }], /没有可读取的数据表/],
        [{ ...settings, documentUrl: 'https://example.feishu.cn/wiki/abc' }, [token, { code: 0, data: { node: { obj_type: 'docx' } } }], /知识库链接/],
        [settings, [token, new Response('<html>gateway</html>')], /飞书返回/]
    ]) {
        const input = fixture(...replies);
        const result = await testFeishuConnection(config, input);
        assert.equal(result.ok, false);
        assert.match(result.message, message);
        assert.equal(input.calls.length, replies.length);
    }
});

test('distinguishes credential, permissions, bad identifiers, quota and availability errors without leaking upstream details', async () => {
    for (const [stage, http, code, message] of [
        ['auth', 400, 20002, /App Secret/], ['auth', 400, 20069, /尚未安装或启用/],
        ['wiki', 403, 99991672, /知识库读取权限/],
        ['records', 200, 1254041, /找不到目标/], ['records', 403, 1254302, /读取权限不足/],
        ['records', 429, 99991400, /频繁/], ['auth', 502, 0, /暂时不可用/], ['records', 504, 1255040, /超时/]
    ]) {
        const response = Response.json({ code, msg: 'PRIVATE_ERROR' }, { status: http });
        const input = stage === 'auth' ? fixture(response) : fixture(token, response);
        const config = stage === 'wiki' ? { ...settings, documentUrl: 'https://example.feishu.cn/wiki/node' } : settings;
        const result = await testFeishuConnection(config, input);
        assert.equal(result.ok, false);
        assert.match(result.message, message);
        assert.doesNotMatch(result.message, /PRIVATE_ERROR|synthetic-tenant-token|dummy&=secret/);
    }
});

test('reports network failures and cancellation without exposing the underlying request or token', async () => {
    const fetchImpl = async (_url, { signal }) => {
        signal.throwIfAborted();
        throw new Error('sensitive details');
    };
    const network = await testFeishuConnection(settings, { fetchImpl });
    assert.match(network.message, /检查网络/);
    assert.equal(network.ok, false);
    const deadline = AbortSignal.abort(new DOMException('upstream details', 'TimeoutError'));
    const timeout = await testFeishuConnection(settings, { fetchImpl, signal: deadline });
    assert.deepEqual(timeout, { ok: false, message: '连接飞书超时，请检查网络后重试。' });
    const cancelled = await testFeishuConnection(settings, { fetchImpl, signal: AbortSignal.abort() });
    assert.match(cancelled.message, /取消/);
});
