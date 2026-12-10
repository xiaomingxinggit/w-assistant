const maxBodyBytes = 8192;
const fields = new Set(['appId', 'appSecret', 'documentUrl', 'appToken', 'tableId']);
const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const loopbackHost = /^(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i;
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

function isLocalSettingsRequest(req) {
    const { host = '', origin, 'sec-fetch-site': site } = req.headers;
    const match = loopbackHost.exec(host);
    if (req.url !== '/api/settings/feishu' && !req.url.startsWith('/api/settings/feishu?')) return false;
    if (!match || Number(match[2] ?? 80) !== req.socket.localPort || !loopbackAddresses.has(req.socket.remoteAddress)) return false;
    if (req.headers.forwarded || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers['x-forwarded-proto']) return false;
    const localOrigin = new URL(`http://${host}`).origin;
    if (origin !== undefined && origin !== localOrigin) return false;
    return req.method === 'PATCH'
        ? origin === localOrigin && (site === undefined || site === 'same-origin')
        : site === undefined || site === 'same-origin' || site === 'none';
}

class InvalidSettings extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

async function readPatch(req) {
    if (Number(req.headers['content-length']) > maxBodyBytes) throw new InvalidSettings('飞书设置内容过长', 413);
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBodyBytes) throw new InvalidSettings('飞书设置内容过长', 413);
        chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new InvalidSettings('飞书设置需要有效的 JSON'); }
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

function normalizePatch(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InvalidSettings('飞书设置需要 JSON 对象');
    return Object.fromEntries(Object.entries(body).map(([field, value]) => {
        if (!fields.has(field)) throw new InvalidSettings('飞书设置包含未知字段');
        const maxLength = field === 'documentUrl' ? 4096 : field === 'appSecret' ? 1024 : 256;
        if (typeof value !== 'string' || value.length > maxLength || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
            throw new InvalidSettings('飞书设置字段格式不正确');
        }
        const trimmed = value.trim();
        if (field === 'documentUrl') return [field, normalizeDocumentUrl(trimmed)];
        if (field === 'appSecret') {
            if (value && !trimmed) throw new InvalidSettings('App Secret 不能只包含空白字符');
            return [field, value];
        }
        if (trimmed && !/^[a-zA-Z0-9_-]+$/.test(trimmed)) throw new InvalidSettings('飞书标识只能包含字母、数字、下划线和短横线');
        return [field, trimmed];
    }));
}

async function handleFeishuSettings(req, res, settings) {
    if (!isLocalSettingsRequest(req)) {
        writeJson(res, 403, { error: '请从本机总控打开飞书设置' });
        return;
    }
    res.setHeader('Allow', 'GET, PATCH');
    if (!['GET', 'PATCH'].includes(req.method)) {
        writeJson(res, 405, { error: '此接口只支持读取和保存飞书设置' });
        return;
    }
    if (req.method === 'PATCH' && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        writeJson(res, 415, { error: '飞书设置只接受 JSON' });
        return;
    }
    try {
        const current = req.method === 'GET' ? await settings.read() : await settings.patch(normalizePatch(await readPatch(req)));
        writeJson(res, 200, current);
    } catch (error) {
        if (res.destroyed) return;
        if (error instanceof InvalidSettings) {
            req.resume();
            writeJson(res, error.status, { error: error.message });
            return;
        }
        writeJson(res, 500, { error: req.method === 'GET' ? '无法读取飞书设置' : '无法保存飞书设置' });
    }
}

module.exports = { handleFeishuSettings };
