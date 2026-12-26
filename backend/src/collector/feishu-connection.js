const { connectFeishu } = require('./feishu-base');
const { ReportError } = require('./qianchuan-browser/network');

const tokenUrl = 'https://accounts.feishu.cn/oauth/v3/token';
const apiRoot = 'https://open.feishu.cn/open-apis';
const identifier = /^[a-zA-Z0-9_-]{1,256}$/;
const invalidReply = '飞书返回了无法识别的数据，请稍后重试。';

class ConnectionError extends Error {}

function targetFromSettings({ documentUrl, appToken, tableId }) {
    let wikiToken;
    if (documentUrl) {
        const url = URL.canParse(documentUrl) && new URL(documentUrl);
        const match = url && /^\/(base|wiki)\/([\w-]+)\/?$/i.exec(url.pathname);
        if (!match || url.protocol !== 'https:' || !url.hostname.endsWith('.feishu.cn') || url.username || url.password || url.port) {
            throw new ConnectionError('请填写飞书多维表格链接，或指向多维表格的知识库链接。');
        }
        if (match[1].toLowerCase() === 'base') appToken ||= match[2];
        else wikiToken = match[2];
        tableId ||= url.searchParams.get('table');
    }
    if (!appToken && !wikiToken) throw new ConnectionError('请填写多维表格链接或 App Token。');
    for (const value of [appToken, wikiToken, tableId]) {
        if (value && !identifier.test(value)) throw new ConnectionError('表格标识无效，请检查链接、App Token 和 Table ID。');
    }
    return { appToken, wikiToken, tableId };
}

function apiError(stage, status, code) {
    if (status === 429 || code === 99991400) return '飞书请求过于频繁，请稍后重试。';
    if (status === 408 || status === 504 || code === 1255040) return '飞书请求超时，请重试。';
    if (status >= 500) return '飞书服务暂时不可用，请稍后重试。';
    if (stage === 'auth') {
        if (code === 20009 || code === 20069) return '飞书应用尚未安装或启用，请检查应用发布状态。';
        if ([20002, 20048, 20130, 20140].includes(code) || status === 401) return '应用认证失败，请检查 App ID、App Secret 和应用认证方式。';
        return '飞书应用认证失败，请检查应用凭证和应用状态。';
    }
    if (status === 401 || [99991663, 99991668, 99991677].includes(code)) return '飞书访问凭证无效或已过期，请重新测试。';
    const denied = status === 403 || [99991672, 99991676, 1254302, 1254304, 91403].includes(code);
    if (stage === 'wiki') {
        return denied ? '应用缺少知识库读取权限。请授权此知识库节点，或在高级设置中填写 App Token。'
            : '无法获取知识库节点，请检查链接及应用的知识库访问权限。';
    }
    if (denied) return '表格读取权限不足，请为应用开通多维表格读取权限，并授予目标表格的阅读权限。';
    if (status === 404 || [1254003, 1254004, 1254040, 1254041].includes(code)) return '找不到目标多维表格或数据表，请检查链接、App Token 和 Table ID。';
    return Number.isSafeInteger(code) && code !== 0 ? `飞书读取失败（错误码 ${code}）。` : '飞书读取失败，请稍后重试。';
}

function pageItems(data) {
    if (Array.isArray(data?.items)) return data.items;
    if (data?.items == null && (data?.total === 0 || data?.total == null) && data?.has_more === false) return [];
    throw new ConnectionError(invalidReply);
}

async function testFeishuConnection(config, { fetchImpl = globalThis.fetch, signal, sync } = {}) {
    const deadline = AbortSignal.timeout(12000);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;

    async function request(stage, url, options) {
        requestSignal.throwIfAborted();
        const response = await fetchImpl(url, { ...options, redirect: 'error', signal: requestSignal });
        const body = await response.json().catch(() => null);
        requestSignal.throwIfAborted();
        if (!response.ok || (Number.isSafeInteger(body?.code) && body.code !== 0)) {
            throw new ConnectionError(apiError(stage, response.status, body?.code));
        }
        if (body?.code !== 0) throw new ConnectionError(invalidReply);
        return body;
    }

    try {
        if (!config.appId || !config.appSecret) throw new ConnectionError('请填写 App ID 和 App Secret。');
        let { appToken, wikiToken, tableId } = targetFromSettings(config);
        const dest = sync && appToken && tableId && await sync.destination();
        if (dest && dest.appToken === appToken && dest.tableId === tableId) {
            const binding = await sync.sheetBinding(dest.key);
            if (binding.appId === config.appId && binding.workspace?.personalRoot) {
                const drive = await connectFeishu(config, fetchImpl, requestSignal, sync.settings, binding);
                if (drive.personalRoot !== binding.workspace.personalRoot) throw new ConnectionError('请核对绑定的飞书个人云盘。');
                const records = await drive.request(`/bitable/v1/apps/${appToken}/tables/${tableId}/records/search?page_size=1`, {});
                const items = pageItems(records.data);
                return { ok: true, message: items.length ? '连接成功，已读取表格记录。' : '连接成功，当前表格未读到记录。' };
            }
        }
        const auth = await request('auth', tokenUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'client_credentials', client_id: config.appId, client_secret: config.appSecret })
        });
        if (typeof auth.access_token !== 'string' || !auth.access_token.trim()) throw new ConnectionError(invalidReply);
        const headers = { Authorization: `Bearer ${auth.access_token}` };
        if (!appToken) {
            const wiki = await request('wiki', `${apiRoot}/wiki/v2/spaces/get_node?token=${wikiToken}`, { headers });
            const node = wiki.data?.node;
            if (!node?.obj_type) throw new ConnectionError(invalidReply);
            if (node.obj_type !== 'bitable') throw new ConnectionError('请选择指向多维表格的知识库链接。');
            appToken = node.obj_token;
            if (typeof appToken !== 'string' || !identifier.test(appToken)) throw new ConnectionError(invalidReply);
        }
        const tablesUrl = `${apiRoot}/bitable/v1/apps/${appToken}/tables`;
        if (!tableId) {
            const tables = await request('tables', `${tablesUrl}?page_size=1`, { headers });
            const items = pageItems(tables.data);
            if (!items.length) throw new ConnectionError('当前应用没有可读取的数据表，请检查表格及其授权。');
            tableId = items[0]?.table_id;
            if (typeof tableId !== 'string' || !identifier.test(tableId)) throw new ConnectionError(invalidReply);
        }
        const records = await request('records', `${tablesUrl}/${tableId}/records/search?page_size=1`, {
            method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}'
        });
        const items = pageItems(records.data);
        return { ok: true, message: items.length ? '连接成功，已读取表格记录。' : '连接成功，当前应用未读到记录。' };
    } catch (error) {
        if (error instanceof ConnectionError || error instanceof ReportError) return { ok: false, message: error.message };
        if (requestSignal.aborted) {
            return { ok: false, message: requestSignal.reason?.name === 'TimeoutError' ? '连接飞书超时，请检查网络后重试。' : '连接测试已取消。' };
        }
        return { ok: false, message: '无法连接飞书，请检查网络后重试。' };
    }
}

module.exports = { testFeishuConnection };
