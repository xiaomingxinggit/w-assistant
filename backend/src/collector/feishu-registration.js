const timers = require('node:timers/promises');
const { gzipSync } = require('node:zlib');
const qrcode = require('qrcode-generator');

const registrationUrl = 'https://accounts.feishu.cn/oauth/v1/app/registration';
const registrationScopes = Object.freeze([
    'application:application:self_manage', 'bitable:app', 'drive:drive', 'sheets:spreadsheet'
]);
const addons = gzipSync(JSON.stringify({ preset: false, scopes: { tenant: registrationScopes } })).toString('base64url');

class RegistrationError extends Error {
    constructor(code = 'registration_failed') {
        super({
            abort: '飞书连接已取消。',
            expired_token: '二维码已过期，请重新扫码。',
            access_denied: '已拒绝飞书授权。',
            unsupported_domain: '仅支持中国大陆版飞书。',
            registration_failed: '无法连接飞书，请重试。'
        }[code]);
        this.code = code;
    }
}

function registrationQR(uri, appId) {
    if (typeof uri !== 'string') throw new RegistrationError();
    const link = new URL(uri);
    if (link.protocol !== 'https:' || !link.hostname.endsWith('.feishu.cn') || link.username || link.password || link.port) {
        throw new RegistrationError('unsupported_domain');
    }
    link.searchParams.delete('createOnly');
    link.searchParams.delete('clientID');
    const preset = appId ? { clientID: appId } : { name: 'w-小助手' };
    const params = { from: 'sdk', source: 'node-sdk/w-assistant', tp: 'sdk', ...preset, addons };
    for (const [key, value] of Object.entries(params)) link.searchParams.set(key, value);
    const qr = qrcode(0, 'M');
    qr.addData(link.toString());
    qr.make();
    const svg = qr.createSvgTag(3, 12).replace('<svg ', '<svg shape-rendering="crispEdges" ');
    return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

function milliseconds(seconds) {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds * 1000 > 0x7fffffff) throw new RegistrationError();
    return seconds * 1000;
}

function credentials({ client_id: appId, client_secret: appSecret, user_info: user }) {
    const openId = user?.open_id;
    if (typeof appId !== 'string' || !/^cli_[\w-]{1,252}$/.test(appId) ||
        typeof appSecret !== 'string' || !/^[!-~]+$/.test(appSecret) ||
        (user !== undefined && (!user || typeof user !== 'object' || Array.isArray(user))) ||
        (openId !== undefined && (typeof openId !== 'string' || !/^ou_[\w-]{10,253}$/.test(openId)))) {
        throw new RegistrationError();
    }
    return { appId, appSecret, openId: openId || '' };
}

async function post(fetchImpl, params, signal) {
    const response = await fetchImpl(registrationUrl, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params)
    });
    signal.throwIfAborted();
    const body = await response.json();
    signal.throwIfAborted();
    // 飞书在等待扫码和要求降速时也会返回 HTTP 400。
    if (response.redirected || (!response.ok && !(response.status === 400 && body?.error))) throw new RegistrationError();
    if (body?.user_info?.tenant_brand !== undefined && body.user_info.tenant_brand !== 'feishu') {
        throw new RegistrationError('unsupported_domain');
    }
    if (body?.error === 'expired_token' || body?.error === 'access_denied') throw new RegistrationError(body.error);
    return body;
}

async function registerFeishuApp({ fetchImpl = globalThis.fetch, signal, onQRCodeReady, appId }) {
    const expiry = new AbortController();
    const active = signal ? AbortSignal.any([signal, expiry.signal]) : expiry.signal;
    let timer;

    async function request(params) {
        const requestSignal = AbortSignal.any([active, AbortSignal.timeout(12000)]);
        requestSignal.throwIfAborted();
        let stop;
        const stopped = new Promise((_, reject) => { stop = reject; });
        requestSignal.addEventListener('abort', stop, { once: true });
        try {
            return await Promise.race([post(fetchImpl, params, requestSignal), stopped]);
        } finally {
            requestSignal.removeEventListener('abort', stop);
        }
    }

    try {
        const begin = await request({
            action: 'begin', archetype: 'PersonalAgent', auth_method: 'client_secret', request_user_info: 'open_id'
        });
        if (begin.error || typeof begin.device_code !== 'string' || !begin.device_code.trim()) throw new RegistrationError();
        let interval = milliseconds(begin.interval ?? 5);
        const lifetime = milliseconds(begin.expires_in ?? 600);
        const expiresAt = Date.now() + lifetime;
        timer = setTimeout(() => expiry.abort(), lifetime);
        await onQRCodeReady({ qrCode: registrationQR(begin.verification_uri_complete, appId), expiresAt });
        for (;;) {
            if (Date.now() >= expiresAt) throw new RegistrationError('expired_token');
            const reply = await request({ action: 'poll', device_code: begin.device_code });
            if (Date.now() >= expiresAt) throw new RegistrationError('expired_token');
            if (!reply.error) return credentials(reply);
            if (reply.error === 'slow_down') interval += 5000;
            else if (reply.error !== 'authorization_pending') throw new RegistrationError();
            await timers.setTimeout(Math.min(interval, lifetime), undefined, { signal: active });
        }
    } catch (error) {
        if (signal?.aborted) throw new RegistrationError('abort');
        if (expiry.signal.aborted) throw new RegistrationError('expired_token');
        if (error instanceof RegistrationError) throw error;
        throw new RegistrationError();
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { registerFeishuApp, registrationScopes };
