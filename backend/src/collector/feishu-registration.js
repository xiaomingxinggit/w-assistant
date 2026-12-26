const timers = require('node:timers/promises');
const { gzipSync } = require('node:zlib');
const qrcode = require('qrcode-generator');

const registrationUrl = 'https://accounts.feishu.cn/oauth/v1/app/registration';
const tokenUrl = 'https://accounts.feishu.cn/oauth/v3/token';
const registrationScopes = Object.freeze([
    'application:application:self_manage', 'bitable:app', 'drive:drive', 'sheets:spreadsheet'
]);
const drivePermissions = ['drive:drive', 'bitable:app', 'sheets:spreadsheet'];
const driveScopes = Object.freeze([...drivePermissions, 'offline_access']);
const addons = gzipSync(JSON.stringify({
    preset: false, scopes: { tenant: registrationScopes, user: driveScopes }
})).toString('base64url');

class RegistrationError extends Error {
    constructor(code = 'registration_failed') {
        super({
            abort: '飞书连接已取消。',
            expired_token: '二维码已过期，请重新扫码。',
            access_denied: '已拒绝飞书授权。',
            invalid_scope: '请开通并发布飞书用户权限 ' + driveScopes.join(' '),
            unsupported_domain: '仅支持中国大陆版飞书。',
            registration_failed: '无法连接飞书，请重试。'
        }[code]);
        this.code = code;
        if (code === 'invalid_scope') this.permissionDenied = true;
    }
}

function verificationQR(uri, preset) {
    if (typeof uri !== 'string') throw new RegistrationError();
    const link = new URL(uri);
    if (link.protocol !== 'https:' || !link.hostname.endsWith('.feishu.cn') || link.username || link.password || link.port) {
        throw new RegistrationError('unsupported_domain');
    }
    if (preset) {
        link.searchParams.delete('createOnly');
        link.searchParams.delete('clientID');
        const params = { from: 'sdk', source: 'node-sdk/w-assistant', tp: 'sdk', ...preset, addons };
        for (const [key, value] of Object.entries(params)) link.searchParams.set(key, value);
    }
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

async function post(fetchImpl, { url, params, headers }, signal) {
    const response = await fetchImpl(url, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams(params)
    });
    signal.throwIfAborted();
    const body = await response.json();
    signal.throwIfAborted();
    // 飞书在等待扫码和要求降速时也会返回 HTTP 400。
    if (response.redirected) throw new RegistrationError();
    if (url === tokenUrl && (response.ok || response.status === 400) &&
        (body?.error === 'invalid_grant' || [20026, 20037, 20064, 20073].includes(body?.code))) {
        throw new RegistrationError('expired_token');
    }
    if (!response.ok && !(response.status === 400 && body?.error)) throw new RegistrationError();
    if (body?.user_info?.tenant_brand !== undefined && body.user_info.tenant_brand !== 'feishu') {
        throw new RegistrationError('unsupported_domain');
    }
    if (['expired_token', 'access_denied', 'invalid_scope'].includes(body?.error)) throw new RegistrationError(body.error);
    return body;
}

async function deviceFlow({ fetchImpl = globalThis.fetch, signal, onQRCodeReady }, flow) {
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
        const begin = await request(flow.start);
        if (begin.error || typeof begin.device_code !== 'string' || !begin.device_code.trim()) throw new RegistrationError();
        let interval = milliseconds(begin.interval ?? 5);
        const lifetime = milliseconds(begin.expires_in ?? flow.lifetime);
        const expiresAt = Date.now() + lifetime;
        timer = setTimeout(() => expiry.abort(), lifetime);
        await onQRCodeReady({ qrCode: verificationQR(begin.verification_uri_complete, flow.preset), expiresAt });
        const poll = flow.poll(begin.device_code);
        if (flow.waitFirst) await timers.setTimeout(Math.min(interval, lifetime), undefined, { signal: active });
        for (;;) {
            if (Date.now() >= expiresAt) throw new RegistrationError('expired_token');
            const reply = await request(poll);
            if (Date.now() >= expiresAt) throw new RegistrationError('expired_token');
            if (!reply.error) return flow.result(reply);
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

function registerFeishuApp(options) {
    return deviceFlow(options, {
        lifetime: 600,
        preset: options.appId ? { clientID: options.appId } : { name: 'w-小助手' },
        start: { url: registrationUrl, params: {
            action: 'begin', archetype: 'PersonalAgent', auth_method: 'client_secret', request_user_info: 'open_id'
        } },
        poll: device_code => ({ url: registrationUrl, params: { action: 'poll', device_code } }),
        result: credentials
    });
}

function driveGrant({ code, error, access_token: accessToken, refresh_token: refreshToken, expires_in, token_type: type, scope }) {
    if (error || (code !== undefined && code !== 0) || (type !== undefined && type.toLowerCase() !== 'bearer') ||
        typeof accessToken !== 'string' || !/^[!-~]+$/.test(accessToken)) throw new RegistrationError();
    // 刷新令牌本身证明已获离线授权，响应中的 scope 可能只列出业务权限。
    if (!refreshToken || (scope !== undefined && !drivePermissions.every(item => scope.split(' ').includes(item)))) {
        throw new RegistrationError('invalid_scope');
    }
    if (typeof refreshToken !== 'string' || !/^[!-~]+$/.test(refreshToken)) throw new RegistrationError();
    return { accessToken, refreshToken, expiresAt: Date.now() + milliseconds(expires_in) };
}

function authorizeDrive(options) {
    const { appId, appSecret } = options;
    return deviceFlow(options, {
        lifetime: 240, waitFirst: true,
        start: {
            url: 'https://accounts.feishu.cn/oauth/v1/device_authorization',
            headers: { Authorization: 'Basic ' + Buffer.from(appId + ':' + appSecret).toString('base64') },
            params: { client_id: appId, scope: driveScopes.join(' ') }
        },
        poll: device_code => ({
            url: tokenUrl,
            params: { client_id: appId, client_secret: appSecret, device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }
        }),
        result: driveGrant
    });
}

async function refreshDrive({ fetchImpl = globalThis.fetch, signal, appId, appSecret, refreshToken }) {
    if (signal?.aborted) throw new RegistrationError('abort');
    // 刷新令牌仅能使用一次，发出请求后即使取消同步也需接收并保存新令牌。
    try {
        return driveGrant(await post(fetchImpl, {
            url: tokenUrl,
            params: { client_id: appId, client_secret: appSecret, grant_type: 'refresh_token', refresh_token: refreshToken }
        }, AbortSignal.timeout(12000)));
    } catch (error) {
        if (error instanceof RegistrationError) throw error;
        throw new RegistrationError();
    }
}

module.exports = { registerFeishuApp, registrationScopes, authorizeDrive, driveScopes, refreshDrive };
