const { testFeishuConnection } = require('./feishu-connection');
const { FeishuResourcesConflict } = require('../storage/settings');
const { localRequestOrigin, hasDashboardOrigin } = require('./local-request');

const singleResourceBytes = 8192;
const maxListBytes = 1024 * 1024;
const resourceKeys = ['documentUrl', 'appToken', 'tableId'];
const fields = new Set(['appId', 'appSecret', ...resourceKeys]);
const feishuHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+feishu\.cn$/;
const documentPath = /^\/(?:base|wiki|docx|docs|sheets)\/[a-z0-9_-]+\/?$/i;

function writeJson(res, status, body) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff'
    });
    res.end(JSON.stringify(body));
}

class InvalidSettings extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

async function readPatch(req, testing) {
    const maxBodyBytes = testing ? singleResourceBytes : singleResourceBytes + 2 * maxListBytes;
    if (Number(req.headers['content-length']) > maxBodyBytes) throw new InvalidSettings('飞书设置内容过长', 413);
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBodyBytes) throw new InvalidSettings('飞书设置内容过长', 413);
        chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new InvalidSettings('飞书设置需要有效的 JSON'); }
    if (size > singleResourceBytes && !Array.isArray(body?.resources)) throw new InvalidSettings('飞书设置内容过长', 413);
    return body;
}

function normalizeDocumentUrl(value) {
    if (!value) return '';
    let url;
    try { url = new URL(value); } catch {}
    if (!url || !/^https:\/\/[^/@?#\\]+(?:[/?#]|$)/i.test(value) || value.includes('\\')
        || url.protocol !== 'https:' || url.username || url.password || url.port
        || !feishuHost.test(url.hostname) || !documentPath.test(url.pathname)) {
        throw new InvalidSettings('请输入有效的飞书文档链接');
    }
    return url.href;
}

function normalizeField(field, value) {
    const maxLength = field === 'documentUrl' ? 4096 : field === 'appSecret' ? 1024 : 256;
    if (typeof value !== 'string' || value.length > maxLength || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
        throw new InvalidSettings('飞书设置字段格式不正确');
    }
    const trimmed = value.trim();
    if (field === 'documentUrl') return normalizeDocumentUrl(trimmed);
    if (field === 'appSecret') {
        if (value && !trimmed) throw new InvalidSettings('App Secret 不能只包含空白字符');
        return value;
    }
    if (trimmed && !/^[a-zA-Z0-9_-]+$/.test(trimmed)) throw new InvalidSettings('飞书标识只能包含字母、数字、下划线和短横线');
    return trimmed;
}

function normalizeResources(list) {
    if (!Array.isArray(list)) throw new InvalidSettings('资源链接列表格式不正确');
    const ids = new Set();
    const normalized = list.map(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)
            || Object.keys(item).some(key => key !== 'id' && !resourceKeys.includes(key))) {
            throw new InvalidSettings('资源链接字段格式不正确');
        }
        const id = normalizeField('id', item.id);
        if (!id || ids.has(id)) throw new InvalidSettings('资源链接缺少标识或标识重复');
        ids.add(id);
        const resource = Object.fromEntries(resourceKeys.map(key => [key, normalizeField(key, Object.hasOwn(item, key) ? item[key] : '')]));
        if (!Object.values(resource).some(Boolean)) throw new InvalidSettings('请填写资源链接或表格标识');
        return { id, ...resource };
    });
    if (Buffer.byteLength(JSON.stringify(normalized)) > maxListBytes) throw new InvalidSettings('飞书资源链接列表过长', 413);
    return normalized;
}

function normalizePatch(body, testing) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InvalidSettings('飞书设置需要 JSON 对象');
    if ('expectedResources' in body && !('resources' in body)) throw new InvalidSettings('请提供要保存的资源链接列表');
    if ('resources' in body && resourceKeys.some(key => key in body)) throw new InvalidSettings('请仅使用资源链接列表提交多条链接');
    return Object.fromEntries(Object.entries(body).map(([field, value]) => {
        if (!testing && field === 'expectedRevision') return [field, normalizeField(field, value)];
        if (!testing && (field === 'resources' || field === 'expectedResources')) return [field, normalizeResources(value)];
        if (!fields.has(field)) throw new InvalidSettings('飞书设置包含未知字段');
        return [field, normalizeField(field, value)];
    }));
}

async function testDraft(res, settings, draft, fetchImpl, sync) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once('close', cancel);
    try {
        if (res.destroyed) return;
        let config;
        try { config = await settings.connectionConfig(draft, controller.signal); }
        catch { throw new InvalidSettings('无法读取已保存的飞书配置，请重新填写凭据后测试', 500); }
        if (controller.signal.aborted) return;
        const result = await testFeishuConnection(config, {
            fetchImpl, signal: controller.signal, sync: draft.appSecret === undefined ? sync : undefined
        });
        if (!controller.signal.aborted) writeJson(res, 200, { ok: result.ok, message: result.message });
    } finally {
        res.off('close', cancel);
    }
}

async function handleFeishuSettings(req, res, settings, pathname, fetchImpl, sync) {
    const testing = pathname === '/api/settings/feishu/test';
    const requireOrigin = req.method === 'PATCH' || (testing && req.method === 'POST');
    if (!hasDashboardOrigin(req, localRequestOrigin(req, pathname), requireOrigin)) {
        writeJson(res, 403, { error: '请从本机总控打开飞书设置' });
        return;
    }
    const methods = testing ? ['POST'] : ['GET', 'PATCH'];
    res.setHeader('Allow', methods.join(', '));
    if (!methods.includes(req.method)) {
        writeJson(res, 405, { error: testing ? '连接测试仅支持 POST' : '此接口只支持读取和保存飞书设置' });
        return;
    }
    if (req.method !== 'GET' && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        writeJson(res, 415, { error: '飞书设置只接受 JSON' });
        return;
    }
    try {
        await sync?.prepare();
        if (req.method === 'GET') {
            writeJson(res, 200, await settings.read(Boolean(sync)));
            return;
        }
        const draft = normalizePatch(await readPatch(req, testing), testing);
        if (testing) {
            await testDraft(res, settings, draft, fetchImpl, sync);
            return;
        }
        const { expectedRevision, ...changes } = draft;
        writeJson(res, 200, await settings.patch(changes, { revision: expectedRevision, includeRevision: Boolean(sync) }));
    } catch (error) {
        if (res.destroyed) return;
        if (error instanceof FeishuResourcesConflict) {
            writeJson(res, 409, { error: error.message });
            return;
        }
        if (error instanceof InvalidSettings) {
            req.resume();
            writeJson(res, error.status, { error: error.message });
            return;
        }
        writeJson(res, 500, { error: testing ? '飞书连接测试失败' : req.method === 'GET' ? '无法读取飞书设置' : '无法保存飞书设置' });
    }
}

module.exports = { handleFeishuSettings };
