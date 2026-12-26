const assert = require('node:assert/strict');
const test = require('node:test');
const { setImmediate } = require('node:timers/promises');
const { gunzipSync } = require('node:zlib');
const qrcode = require('qrcode-generator');
const { registerFeishuApp, registrationScopes, authorizeDrive, refreshDrive } = require('../src/collector/feishu-registration');

const begin = {
    verification_uri_complete: 'https://open.feishu.cn/confirm?user_code=example%2Bcode',
    device_code: 'private-device&code', interval: 2, expires_in: 60
};
const approved = {
    client_id: 'cli_example', client_secret: 'private-secret',
    user_info: { tenant_brand: 'feishu', open_id: 'ou_example_personal_owner' }
};
const fault = error => Response.json({ error, error_description: 'private-description' }, { status: 400 });

function fixture(...replies) {
    const calls = [], codes = [];
    return {
        calls, codes,
        onQRCodeReady(info) { codes.push(info); },
        async fetchImpl(url, options) {
            calls.push({ url, ...options, at: Date.now() });
            if (!replies.length) throw new Error('Unexpected fetch');
            const reply = replies.shift();
            if (typeof reply === 'function') return reply(options);
            return reply instanceof Response ? reply : Response.json(reply);
        }
    };
}

test('requests personal drive access separately from the base tenant permissions when registering a Feishu app', async t => {
    const encoder = t.mock.method(qrcode, 'stringToBytes');
    const input = fixture({ ...begin, verification_uri_complete: begin.verification_uri_complete + '&createOnly=true' }, approved);
    const start = Date.now();
    const result = await registerFeishuApp(input);
    assert.deepEqual(result, { appId: 'cli_example', appSecret: 'private-secret', openId: 'ou_example_personal_owner' });
    assert.deepEqual(input.calls.map(call => Object.fromEntries(call.body)), [
        { action: 'begin', archetype: 'PersonalAgent', auth_method: 'client_secret', request_user_info: 'open_id' },
        { action: 'poll', device_code: 'private-device&code' }
    ]);
    for (const call of input.calls) {
        assert.equal(call.url, 'https://accounts.feishu.cn/oauth/v1/app/registration');
        assert.equal(call.method, 'POST');
        assert.equal(call.redirect, 'error');
        assert.equal(call.headers['Content-Type'], 'application/x-www-form-urlencoded');
        assert.ok(call.signal instanceof AbortSignal);
    }
    assert.equal(input.codes.length, 1);
    const [info] = input.codes;
    assert.deepEqual(Object.keys(info).sort(), ['expiresAt', 'qrCode']);
    assert.ok(info.expiresAt >= start + 60000 && info.expiresAt <= Date.now() + 60000);
    assert.match(info.qrCode, /^data:image\/svg\+xml;base64,/);
    const svg = Buffer.from(info.qrCode.split(',')[1], 'base64').toString();
    assert.match(svg, /^<svg .*shape-rendering="crispEdges".*<rect [^>]+fill="white".*<path d="M12,12l3,0/);
    assert.doesNotMatch(svg, /private|user_code|href=|<script/);
    const link = new URL(encoder.mock.calls[0].arguments[0]);
    assert.equal(link.origin + link.pathname, 'https://open.feishu.cn/confirm');
    assert.equal(link.searchParams.has('createOnly'), false);
    const { addons, ...params } = Object.fromEntries(link.searchParams);
    assert.deepEqual(params, {
        user_code: 'example+code', from: 'sdk', source: 'node-sdk/w-assistant', tp: 'sdk', name: 'w-小助手'
    });
    assert.match(addons, /^[\w-]+$/);
    const manifest = JSON.parse(gunzipSync(Buffer.from(addons, 'base64url')));
    const tenant = ['application:application:self_manage', 'bitable:app', 'drive:drive', 'sheets:spreadsheet'];
    assert.deepEqual(manifest, { preset: false, scopes: {
        tenant, user: ['drive:drive', 'bitable:app', 'sheets:spreadsheet', 'offline_access']
    } });
    assert.deepEqual(registrationScopes, tenant);
});

const authorization = {
    ...begin, verification_uri_complete: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=xyz&user_code=example%2Bcode'
};
const app = { appId: 'cli_example', appSecret: 'private-secret' };
const grant = {
    code: 0, access_token: 'private-access', refresh_token: 'private-refresh', expires_in: 3510,
    token_type: 'Bearer', scope: 'offline_access sheets:spreadsheet drive:drive bitable:app'
};

test('requests renewable personal drive access and renders the original device verification link', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const encoder = t.mock.method(qrcode, 'stringToBytes');
    const input = fixture(authorization, fault('authorization_pending'), fault('slow_down'), grant);
    const result = authorizeDrive({ ...app, ...input });
    await setImmediate();
    assert.deepEqual(input.codes.map(code => code.expiresAt), [60000]);
    assert.match(input.codes[0].qrCode, /^data:image\/svg\+xml;base64,/);
    assert.equal(encoder.mock.calls[0].arguments[0], authorization.verification_uri_complete);
    const [start] = input.calls;
    assert.equal(start.url, 'https://accounts.feishu.cn/oauth/v1/device_authorization');
    assert.equal(start.headers.Authorization, 'Basic ' + Buffer.from('cli_example:private-secret').toString('base64'));
    assert.deepEqual(Object.fromEntries(start.body), {
        client_id: 'cli_example', scope: 'drive:drive bitable:app sheets:spreadsheet offline_access'
    });
    for (const wait of [2000, 2000, 7000]) {
        t.mock.timers.tick(wait);
        await setImmediate();
    }
    assert.deepEqual(await result, { accessToken: 'private-access', refreshToken: 'private-refresh', expiresAt: 3521000 });
    assert.deepEqual(input.calls.map(call => call.at), [0, 2000, 4000, 11000]);
    for (const call of input.calls) {
        assert.equal(call.method, 'POST');
        assert.equal(call.redirect, 'error');
        assert.equal(call.headers['Content-Type'], 'application/x-www-form-urlencoded');
        if (call === start) continue;
        assert.equal(call.url, 'https://accounts.feishu.cn/oauth/v3/token');
        assert.equal(call.headers.Authorization, undefined);
        assert.deepEqual(Object.fromEntries(call.body), {
            client_id: 'cli_example', client_secret: 'private-secret',
            device_code: 'private-device&code', grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
        });
    }
});

test('refuses partial grants, malformed user tokens and provider errors without revealing secrets', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    for (const [reply, code] of [
        [fault('access_denied'), 'access_denied'], [fault('invalid_grant'), 'expired_token'],
        [fault('invalid_scope'), 'invalid_scope'],
        [{ ...grant, scope: 'drive:drive offline_access' }, 'invalid_scope'],
        [{ ...grant, refresh_token: undefined }, 'invalid_scope'],
        [{ ...grant, token_type: 'DPoP' }, 'registration_failed'],
        [{ ...grant, code: 400 }, 'registration_failed'],
        [{ ...grant, access_token: ['private-access'] }, 'registration_failed'],
        [{ ...grant, refresh_token: ' ' }, 'registration_failed'],
        [{ ...grant, expires_in: 0 }, 'registration_failed']
    ]) {
        const input = fixture(authorization, reply);
        const check = assert.rejects(authorizeDrive({ ...app, ...input }), error => {
            assert.equal(error.code, code);
            assert.equal(Boolean(error.permissionDenied), code === 'invalid_scope');
            assert.doesNotMatch(error.stack + JSON.stringify(error), /private/);
            return true;
        });
        await setImmediate();
        t.mock.timers.tick(2000);
        await check;
    }
});

test('aborts user authorization before polling and never sends a token request to a verification link', async () => {
    const controller = new AbortController();
    const input = fixture(authorization);
    await assert.rejects(authorizeDrive({ ...app, ...input, signal: controller.signal,
        onQRCodeReady: () => controller.abort() }), { code: 'abort' });
    assert.equal(input.calls.length, 1);
    const untrusted = fixture({ ...authorization, verification_uri_complete: 'https://untrusted.invalid/verify' });
    await assert.rejects(authorizeDrive({ ...app, ...untrusted }), { code: 'unsupported_domain' });
    assert.equal(untrusted.codes.length, 0);
    assert.equal(untrusted.calls.length, 1);
});

test('rotates the single-use refresh token once and uses the actual access token lifetime', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 100000 });
    const controller = new AbortController();
    const input = fixture(() => {
        controller.abort();
        return Response.json(grant);
    });
    const result = await refreshDrive({ ...app, ...input, refreshToken: 'private-old+value', signal: controller.signal });
    assert.deepEqual(result, { accessToken: 'private-access', refreshToken: 'private-refresh', expiresAt: 3610000 });
    assert.equal(input.calls.length, 1);
    const [call] = input.calls;
    assert.equal(call.url, 'https://accounts.feishu.cn/oauth/v3/token');
    assert.equal(call.redirect, 'error');
    assert.equal(call.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(call.headers.Authorization, undefined);
    assert.deepEqual(Object.fromEntries(call.body), {
        grant_type: 'refresh_token', refresh_token: 'private-old+value', client_id: 'cli_example', client_secret: 'private-secret'
    });
    assert.deepEqual(input.codes, []);
});

test('有效刷新令牌可证明离线授权，仍需云盘、电子表格和多维表格权限', async () => {
    const scopes = ['drive:drive', 'sheets:spreadsheet', 'bitable:app'];
    const refresh = reply => refreshDrive({ ...app, ...fixture(reply), refreshToken: 'private-old' });
    const reply = { ...grant, scope: scopes.join(' ') };
    assert.equal((await refresh(reply)).refreshToken, grant.refresh_token);
    for (const missing of scopes) {
        await assert.rejects(refresh({ ...reply, scope: scopes.filter(s => s !== missing).join(' ') }), { code: 'invalid_scope' });
    }
    await assert.rejects(refresh({ ...reply, refresh_token: '' }), { code: 'invalid_scope' });
});

test('distinguishes expired drive grants from transient refresh failures without retrying or exposing secrets', async () => {
    for (const [reply, expected] of [
        [fault('invalid_grant'), 'expired_token'], [fault('access_denied'), 'access_denied'],
        ...[20026, 20037, 20064, 20073].map(code => [
            Response.json({ code, error: 'invalid_request', error_description: 'private-reason' }, { status: 400 }), 'expired_token'
        ]),
        [() => { throw new Error('private-transport-error'); }, 'registration_failed'],
        [Response.json({ error: 'server_error' }, { status: 503 }), 'registration_failed']
    ]) {
        const input = fixture(reply);
        await assert.rejects(refreshDrive({ ...app, ...input, refreshToken: 'private-old' }), error => {
            assert.equal(error.code, expected);
            assert.doesNotMatch(error.stack + JSON.stringify(error), /private/);
            return true;
        });
        assert.equal(input.calls.length, 1);
    }
    const input = fixture(grant);
    await assert.rejects(refreshDrive({ ...app, ...input, refreshToken: 'private-old', signal: AbortSignal.abort() }), { code: 'abort' });
    assert.equal(input.calls.length, 0);
});

test('preselects the previous app when a managed binding outlives its local credentials', async t => {
    const encoder = t.mock.method(qrcode, 'stringToBytes');
    await registerFeishuApp({ ...fixture(begin, approved), appId: 'cli_example' });
    const url = new URL(encoder.mock.calls[0].arguments[0]);
    assert.equal(url.searchParams.get('clientID'), 'cli_example');
    assert.ok(!url.searchParams.has('name'));
    assert.ok(!url.searchParams.has('createOnly'));
});

test('polls immediately, respects HTTP 400 pending and keeps the increased interval after slow_down', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const input = fixture(begin, fault('authorization_pending'), fault('slow_down'), fault('authorization_pending'), approved);
    const registration = registerFeishuApp(input);
    await setImmediate();
    for (const [count, wait] of [[2, 2000], [3, 7000], [4, 7000]]) {
        t.mock.timers.tick(wait - 1);
        await setImmediate();
        assert.equal(input.calls.length, count);
        t.mock.timers.tick(1);
        await setImmediate();
    }
    assert.equal((await registration).appId, approved.client_id);
    assert.deepEqual(input.calls.map(call => call.at), [0, 0, 2000, 9000, 16000]);
});

test('uses the SDK defaults and leaves a missing optional open ID for the owner check', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const input = fixture({ ...begin, interval: undefined, expires_in: undefined },
        fault('authorization_pending'), { ...approved, user_info: undefined });
    const registration = registerFeishuApp(input);
    await setImmediate();
    assert.equal(input.codes[0].expiresAt, 600000);
    t.mock.timers.tick(5000);
    assert.equal((await registration).openId, '');
    assert.equal(input.calls[2].at, 5000);
});

test('refuses invalid or untrusted verification links, device codes and polling parameters before showing a QR', async () => {
    for (const overrides of [
        { verification_uri_complete: 'http://accounts.feishu.cn/confirm' },
        { verification_uri_complete: 'https://accounts.feishu.cn.evil.test/confirm' },
        { verification_uri_complete: 'https://user:pass@open.feishu.cn/confirm' },
        { verification_uri_complete: 'https://open.feishu.cn:444/confirm' },
        { verification_uri_complete: 'https://accounts.larksuite.com/confirm' },
        { verification_uri_complete: 'private-invalid-url' }, { device_code: ' ' }, { device_code: {} },
        { expires_in: -1 }, { expires_in: 1e10 }, { interval: 0 }, { interval: '2' }
    ]) {
        const input = fixture({ ...begin, ...overrides }, approved);
        await assert.rejects(registerFeishuApp(input), error => !String(error).includes('private'));
        assert.equal(input.calls.length, 1);
        assert.equal(input.codes.length, 0);
    }
});

test('never follows a tenant switch or echoes provider errors or secrets', async () => {
    for (const [reply, code] of [
        [fault('access_denied'), 'access_denied'], [fault('expired_token'), 'expired_token'],
        [{ ...approved, user_info: { tenant_brand: 'lark' } }, 'unsupported_domain'],
        [fault('private-error'), 'registration_failed'], [new Response('private-html'), 'registration_failed'],
        [Response.json(approved, { status: 400 }), 'registration_failed'],
        [Response.json(approved, { status: 502 }), 'registration_failed'],
        [() => { throw new Error('private-transport-error'); }, 'registration_failed']
    ]) {
        const input = fixture(begin, reply);
        await assert.rejects(registerFeishuApp(input), error => {
            assert.equal(error.code, code);
            assert.doesNotMatch(error.stack + JSON.stringify(error), /private/);
            return true;
        });
        assert.equal(input.calls.length, 2);
    }
});

test('rejects partial credentials or a malformed supplied open ID instead of silently losing the scanner identity', async () => {
    for (const overrides of [
        { client_id: '../private' }, { client_id: ['cli_example'] }, { client_secret: '' }, { client_secret: {} },
        { user_info: [] }, { user_info: 'private-value' }, { user_info: { open_id: 'ou_123' } },
        { user_info: { open_id: '' } }, { user_info: { open_id: ['ou_example_personal_owner'] } }
    ]) {
        const input = fixture(begin, { ...approved, ...overrides });
        await assert.rejects(registerFeishuApp(input), { code: 'registration_failed' });
        assert.equal(input.calls.length, 2);
    }
});

test('honors cancellation before starting, during the QR callback, and while a request finishes', async () => {
    for (const phase of ['start', 'qr', 'poll']) {
        const controller = new AbortController();
        const abort = () => controller.abort(new Error('private-abort-reason'));
        const input = fixture(begin, () => {
            if (phase === 'poll') abort();
            return Response.json(approved);
        });
        if (phase === 'start') abort();
        if (phase === 'qr') input.onQRCodeReady = abort;
        await assert.rejects(registerFeishuApp({ ...input, signal: controller.signal }),
            error => error.code === 'abort' && !String(error).includes('private'));
        assert.equal(input.calls.length, { start: 0, qr: 1, poll: 2 }[phase]);
    }
});

test('cancels an outstanding wait without ever polling again', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const controller = new AbortController();
    const input = fixture(begin, fault('authorization_pending'), approved);
    const registration = registerFeishuApp({ ...input, signal: controller.signal });
    await setImmediate();
    controller.abort();
    await assert.rejects(registration, { code: 'abort' });
    t.mock.timers.tick(60000);
    await setImmediate();
    assert.equal(input.calls.length, 2);
});

test('stops immediately even if a transport delays its response after cancellation', async () => {
    for (const phase of ['begin', 'poll']) {
        const controller = new AbortController();
        const pending = Promise.withResolvers();
        const input = phase === 'begin' ? fixture(() => pending.promise) : fixture(begin, () => pending.promise);
        const registration = registerFeishuApp({ ...input, signal: controller.signal });
        let stopped = false;
        const checked = assert.rejects(registration, { code: 'abort' }).then(() => stopped = true);
        await setImmediate();
        controller.abort();
        await setImmediate();
        const stoppedBeforeResponse = stopped;
        pending.resolve(Response.json(phase === 'begin' ? begin : approved));
        await checked;
        await setImmediate();
        assert.equal(stoppedBeforeResponse, true);
        assert.equal(input.codes.length, phase === 'begin' ? 0 : 1);
        assert.equal(input.calls.length, phase === 'begin' ? 1 : 2);
    }
});

test('enforces expiry even while the poll is waiting for a response', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const input = fixture(begin, ({ signal }) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const registration = registerFeishuApp(input);
    await setImmediate();
    t.mock.timers.tick(60000);
    await assert.rejects(registration, { code: 'expired_token' });
    assert.equal(input.calls[1].signal.aborted, true);
});
