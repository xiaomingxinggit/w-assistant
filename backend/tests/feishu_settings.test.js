const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { CollectorServer } = require('../src/collector/server');
const { FeishuSettings } = require('../src/storage/settings');

const route = '/api/settings/feishu';
const blank = { appId: '', hasAppSecret: false, documentUrl: '', appToken: '', tableId: '', resources: [] };

function singleResourceView(fields) {
    const settings = { ...blank, ...fields };
    const { documentUrl, appToken, tableId } = settings;
    return { ...settings, resources: [{ id: 'legacy', documentUrl, appToken, tableId }] };
}

async function fixture(t) {
    const parent = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(parent, 'w-assistant-feishu-test-'));
    const settingsDir = path.join(root, 'settings');
    const settingsFile = path.join(settingsDir, 'feishu.json');
    const servers = [];
    t.after(async () => {
        for (const server of servers) await new Promise((resolve) => server.stop(resolve));
        assert.equal(path.dirname(root), parent);
        await fs.rm(root, { recursive: true, force: true });
    });
    async function open(feishuFetch) {
        const server = new CollectorServer({ port: 0, settingsDir, dataDir: path.join(root, `data-${servers.length}`), feishuFetch });
        servers.push(server);
        const { host, port } = await new Promise((resolve, reject) => server.start((error, address) => error ? reject(error) : resolve(address)));
        const origin = `http://${host}:${port}`;
        return {
            server, origin,
            get: (headers) => fetch(origin + route, { headers }),
            patch: (body, headers = {}) => fetch(origin + route, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body)
            }),
            check: (body, headers = {}, signal) => fetch(origin + route + '/test', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body), signal
            })
        };
    }
    return { settingsDir, settingsFile, open };
}

function requestWithHost(origin, host, requestPath = route) {
    return new Promise((resolve, reject) => {
        const request = http.get(origin, { path: requestPath, headers: { Host: host } }, (response) => {
            response.resume();
            response.on('end', () => resolve(response));
        });
        request.on('error', reject);
    });
}

function unprotectWindowsSecret(ciphertext) {
    const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($data, $null,
    [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Write([Convert]::ToBase64String($plain))
`;
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return new Promise((resolve, reject) => {
        const child = execFile(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
            { windowsHide: true, timeout: 10000 }, (error, stdout) => {
                if (error) reject(error);
                else resolve(Buffer.from(stdout, 'base64').toString('utf8'));
            });
        child.stdin.end(ciphertext);
    });
}

test('persists partial settings separately from collection data and only reports whether a secret is set', async (t) => {
    const { settingsDir, settingsFile, open } = await fixture(t);
    const first = await open();
    const initial = await first.get();
    assert.equal(initial.headers.get('cache-control'), 'no-store');
    assert.equal(initial.headers.get('access-control-allow-origin'), null);
    assert.deepEqual(await initial.json(), blank);
    await assert.rejects(fs.access(settingsDir), { code: 'ENOENT' });

    const appSecret = 'synthetic-secret-飞书-🚦';
    const documentUrl = 'https://example.feishu.cn/base/base_demo?table=tbl_demo&view=vew_demo';
    const firstSettings = singleResourceView({ appId: 'cli_demo', hasAppSecret: true, documentUrl });
    const saved = await first.patch({ appId: '  cli_demo  ', appSecret, documentUrl });
    assert.equal(saved.status, 200);
    assert.equal(saved.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await saved.json(), firstSettings);
    const raw = await fs.readFile(settingsFile, 'utf8');
    const stored = JSON.parse(raw);
    if (process.platform === 'win32') {
        assert.equal(stored.secret.scheme, 'dpapi-current-user');
        assert.equal(raw.includes(appSecret), false);
        assert.equal(await unprotectWindowsSecret(stored.secret.value), appSecret);
    } else {
        assert.equal(stored.secret.scheme, 'owner-only');
        assert.equal((await fs.stat(settingsDir)).mode & 0o777, 0o700);
        assert.equal((await fs.stat(settingsFile)).mode & 0o777, 0o600);
    }

    const second = await open();
    assert.deepEqual(await (await second.get()).json(), firstSettings);
    assert.deepEqual(await (await second.patch({ appToken: 'app_demo', tableId: 'tbl_demo' })).json(), singleResourceView({
        ...firstSettings, appToken: 'app_demo', tableId: 'tbl_demo'
    }));
    assert.deepEqual(JSON.parse(await fs.readFile(settingsFile, 'utf8')).secret, stored.secret);
    const wiki = 'https://dept.example.feishu.cn/wiki/wiki_demo?table=tbl_another';
    const cleared = await second.patch({ documentUrl: wiki, appSecret: '' });
    assert.deepEqual(await cleared.json(), singleResourceView({ ...firstSettings, hasAppSecret: false, documentUrl: wiki, appToken: 'app_demo', tableId: 'tbl_demo' }));
    assert.equal('secret' in JSON.parse(await fs.readFile(settingsFile, 'utf8')), false);
});

test('accepts supported Feishu document links and rejects alternate origins and invalid fields without changing saved settings', async (t) => {
    const { open } = await fixture(t);
    const client = await open();
    for (const type of ['docx', 'docs', 'sheets', 'wiki', 'base']) {
        const documentUrl = `https://team.feishu.cn/${type}/Doc_demo-0`;
        const response = await client.patch({ documentUrl });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).documentUrl, documentUrl);
    }
    const final = singleResourceView({ documentUrl: 'https://team.feishu.cn/base/Doc_demo-0' });
    for (const documentUrl of [
        'http://team.feishu.cn/base/Doc', 'https://team.feishu.cn.evil.test/base/Doc', 'https://evilfeishu.cn/base/Doc',
        'https://secret@team.feishu.cn/base/Doc', 'https://@team.feishu.cn/base/Doc', 'https://team.feishu.cn:1234/base/Doc',
        'https://team.feishu.cn/base/', 'https://team.feishu.cn/redirect/Doc', 'https://team.feishu.cn/wiki/%2Fdocument'
    ]) {
        const response = await client.patch({ appId: 'cli_should_not_be_saved', documentUrl });
        assert.equal(response.status, 400);
        assert.doesNotMatch(await response.text(), /secret|cli_should_not_be_saved/);
    }
    for (const body of [null, [], { hasAppSecret: true }, { appSecret: null }, { appSecret: '   ' }, { tableId: '../path' }]) {
        assert.equal((await client.patch(body)).status, 400);
    }
    assert.equal((await client.patch({ documentUrl: 'a'.repeat(9000) })).status, 413);
    assert.deepEqual(await (await client.get()).json(), final);
});

test('rejects foreign hosts, cross-site requests, and form writes without CORS', async (t) => {
    const { open } = await fixture(t);
    const client = await open();
    const foreign = 'https://foreign.test';
    for (const response of await Promise.all([
        client.get({ Origin: foreign }), client.get({ 'Sec-Fetch-Site': 'cross-site' }),
        client.get({ 'X-Forwarded-Host': 'foreign.test' }), client.patch({ appId: 'cli_denied' }, { Origin: 'null' }),
        client.patch({ appId: 'cli_denied' }, { 'Sec-Fetch-Site': 'same-site' }),
        fetch(client.origin + route, { method: 'OPTIONS', headers: { Origin: foreign, 'Access-Control-Request-Method': 'PATCH' } }),
        fetch(client.origin + route, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    ])) {
        assert.equal(response.status, 403);
        assert.equal(response.headers.get('access-control-allow-origin'), null);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        await response.text();
    }
    for (const host of ['foreign.test', '127.0.0.1:1', 'localhost.']) {
        const response = await requestWithHost(client.origin, host);
        assert.equal(response.statusCode, 403);
        assert.equal(response.headers['access-control-allow-origin'], undefined);
    }
    const proxyRequest = await requestWithHost(client.origin, new URL(client.origin).host, foreign + route);
    assert.equal(proxyRequest.statusCode, 403);
    const form = await fetch(client.origin + route, {
        method: 'PATCH', headers: { Origin: client.origin, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'appId=cli_denied'
    });
    assert.equal(form.status, 415);
    assert.equal((await fetch(client.origin + route, { method: 'POST' })).status, 405);
    assert.deepEqual(await (await client.get()).json(), blank);
});

test('serializes concurrent partial updates from independent collectors and recovers an abandoned empty lock', async (t) => {
    const { settingsDir, open } = await fixture(t);
    await fs.mkdir(settingsDir);
    const lockFile = path.join(settingsDir, '.feishu.lock');
    await fs.writeFile(lockFile, '');
    const minuteAgo = new Date(Date.now() - 60000);
    await fs.utimes(lockFile, minuteAgo, minuteAgo);
    const [one, two] = await Promise.all([open(), open()]);
    const changes = [{ appId: 'cli_race' }, { appToken: 'app_race' }, { tableId: 'tbl_race' }];
    const responses = await Promise.all(changes.map((change, index) => (index ? one : two).patch(change)));
    for (const response of responses) assert.equal(response.status, 200);
    assert.deepEqual(await (await two.get()).json(), singleResourceView(Object.assign({}, ...changes)));
    assert.deepEqual(await fs.readdir(settingsDir), ['feishu.json']);
});

test('defaults to the Windows current-user settings directory independently of the data directory', { skip: process.platform !== 'win32' }, () => {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    assert.equal(new FeishuSettings().directory, path.join(appData, 'w-assistant', 'settings'));
});

const personal = { appId: 'cli_drive', ownerId: 'ou_private_owner' };
const registration = { appId: personal.appId, openId: personal.ownerId, appSecret: 'test-app-credential' };

async function activateDrive(t, expiresAt = Date.now() + 3600000) {
    const files = await fixture(t);
    const settings = new FeishuSettings(files.settingsDir);
    const revision = await settings.stageRegistration(registration, '');
    const drive = { ownerId: personal.ownerId, accessToken: 'private-access', refreshToken: 'private-refresh', expiresAt };
    const result = await settings.patch({ appId: personal.appId }, { revision, connection: 'activate', drive });
    return { ...files, settings, result };
}

test('个人云盘凭证仅供相同应用及所有者使用，设置和连接测试均不回显', async t => {
    const { settings, settingsDir, settingsFile, result } = await activateDrive(t);
    const raw = await fs.readFile(settingsFile, 'utf8');
    if (process.platform === 'win32') assert.doesNotMatch(raw, /private-access|private-refresh/);
    else assert.equal((await fs.stat(settingsFile)).mode & 0o777, 0o600);
    const saved = await settings.patch({ tableId: 'otherTable' });
    const reopened = new FeishuSettings(settingsDir);
    const exposed = [result, saved, await reopened.read(true), await reopened.connectionConfig({}), await reopened.registration()];
    assert.doesNotMatch(JSON.stringify(exposed), /private-access|private-refresh|accessToken|refreshToken|drive":/);
    assert.equal(await reopened.driveAccess({ ...personal, appId: 'cli_other' }), '');
    assert.equal(await reopened.driveAccess({ ...personal, ownerId: 'ou_other_owner' }), '');
    assert.equal(await reopened.driveAccess(personal), 'private-access');
});

test('个人云盘凭证暂时无法解密时保留错误，不按未授权处理', async t => {
    const { settings, settingsFile } = await activateDrive(t);
    const saved = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
    saved.drive.scheme = 'unreadable';
    await fs.writeFile(settingsFile, JSON.stringify(saved));
    await assert.rejects(settings.driveAccess(personal), /无法读取/);
    assert.deepEqual(JSON.parse(await fs.readFile(settingsFile, 'utf8')), saved);
});

test('扫码所有者与个人授权不一致时拒绝激活并保留暂存的应用', async t => {
    const { settingsDir } = await fixture(t);
    const settings = new FeishuSettings(settingsDir);
    const revision = await settings.stageRegistration(registration, '');
    const drive = { ownerId: 'ou_other_owner', accessToken: 'private-access', refreshToken: 'private-refresh',
        expiresAt: Date.now() + 3600000 };
    await assert.rejects(settings.patch({ appId: personal.appId }, { revision, connection: 'activate', drive }), /所有者/);
    assert.equal((await settings.registration()).revision, revision);
    assert.equal(await settings.driveAccess({ appId: personal.appId, ownerId: drive.ownerId }), '');
});

test('临近到期时跨实例只刷新一次，失败保留原凭证，成功不改变绑定版本', async t => {
    const { settings, settingsDir, settingsFile } = await activateDrive(t, Date.now() + 240000);
    const original = await fs.readFile(settingsFile, 'utf8');
    const revision = (await settings.read(true)).bindingRevision;
    const denied = new Error('需要重新授权');
    await assert.rejects(settings.driveAccess({ ...personal, refresh: async () => { throw denied; } }), e => e === denied);
    assert.equal(await fs.readFile(settingsFile, 'utf8'), original);
    const calls = [];
    const refresh = async token => {
        calls.push(token);
        return { accessToken: 'private-new-access', refreshToken: 'private-new-refresh', expiresAt: Date.now() + 3600000 };
    };
    const second = new FeishuSettings(settingsDir);
    const values = await Promise.all([settings, second].map(s => s.driveAccess({ ...personal, refresh })));
    assert.deepEqual(values, ['private-new-access', 'private-new-access']);
    assert.deepEqual(calls, ['private-refresh']);
    assert.equal((await second.read(true)).bindingRevision, revision);
    assert.equal(await second.driveAccess(personal), 'private-new-access');
    if (process.platform === 'win32') assert.doesNotMatch(await fs.readFile(settingsFile, 'utf8'), /private-new/);
    assert.deepEqual(await fs.readdir(settingsDir), ['feishu.json']);
});

test('手动改密钥、换应用、解绑和重新激活未授权的应用都清除个人云盘凭证', async t => {
    const { settings, settingsFile } = await activateDrive(t);
    const initial = await fs.readFile(settingsFile, 'utf8');
    for (const change of [{ appSecret: '' }, { appSecret: 'new-secret' }, { appId: 'cli_other' }, 'disconnect', 'activate']) {
        await fs.writeFile(settingsFile, initial);
        if (change === 'activate') {
            await settings.stageRegistration(registration, (await settings.read(true)).bindingRevision);
            await settings.patch({ appId: personal.appId }, { connection: change });
        } else if (change === 'disconnect') await settings.patch({}, { connection: change });
        else await settings.patch(change);
        assert.equal(await settings.driveAccess(personal), '');
        assert.ok(!Object.hasOwn(JSON.parse(await fs.readFile(settingsFile, 'utf8')), 'drive'));
    }
});

test('migrates a legacy resource and preserves ordered links across old and new clients', async (t) => {
    const { settingsDir, settingsFile, open } = await fixture(t);
    const legacy = { documentUrl: 'https://old.feishu.cn/wiki/node', appToken: 'appOld', tableId: 'tblOld' };
    const first = { id: 'legacy', ...legacy };
    const second = { id: 'other', documentUrl: 'https://new.feishu.cn/docx/doc2', appToken: '', tableId: '' };
    const oldFile = JSON.stringify({ appId: 'cli_old', ...legacy });
    await fs.mkdir(settingsDir);
    await fs.writeFile(settingsFile, oldFile);
    const a = await open();
    const original = await (await a.get()).json();
    assert.deepEqual(original.resources, [first]);
    assert.equal(await fs.readFile(settingsFile, 'utf8'), oldFile);
    assert.equal((await a.patch({ expectedResources: [first], resources: [first, second] })).status, 200);
    const b = await open();
    const shared = await b.patch({ appId: 'cli_updated' });
    assert.deepEqual((await shared.json()).resources, [first, second]);

    const edited = { ...first, tableId: 'newSheet' };
    assert.deepEqual((await (await a.patch({ tableId: edited.tableId })).json()).resources, [edited, second]);
    const disk = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
    assert.equal(disk.tableId, edited.tableId);
    assert.equal(Object.hasOwn(disk, 'expectedResources'), false);
    // Reproduce a v1.2.0 desktop save, which only updates the flat representation.
    await fs.writeFile(settingsFile, JSON.stringify({ ...disk, tableId: 'fromOldExe' }));
    const updated = { ...edited, tableId: 'fromOldExe' };
    assert.deepEqual((await (await b.get()).json()).resources, [updated, second]);

    const removed = await (await b.patch({ expectedResources: [updated, second], resources: [second] })).json();
    assert.deepEqual(removed.resources, [second]);
    assert.equal(removed.documentUrl, second.documentUrl);
    assert.equal(removed.appToken, '');
    assert.equal(removed.tableId, '');
    assert.equal((await a.patch({ expectedResources: [second], resources: [] })).status, 200);
    assert.deepEqual(await (await (await open()).get()).json(), { ...blank, appId: 'cli_updated' });
    const cleared = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
    assert.deepEqual([cleared.documentUrl, cleared.appToken, cleared.tableId], ['', '', '']);
});

test('checks each resource and atomically detects a stale list from another settings window', async (t) => {
    const { open, settingsFile } = await fixture(t);
    const [a, b] = await Promise.all([open(), open()]);
    const base = { id: 'base', documentUrl: 'https://example.feishu.cn/base/base1', appToken: 'app1', tableId: '' };
    const responses = await Promise.all([a, b].map((client, i) => client.patch({
        expectedResources: [], resources: [{ ...base, id: 'link-' + i }], appId: 'cli_' + i
    })));
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
    const winner = responses.findIndex(r => r.status === 200);
    const expected = [{ ...base, id: 'link-' + winner }];
    const state = await (await a.get()).json();
    assert.equal(state.appId, 'cli_' + winner);
    assert.deepEqual(state.resources, expected);
    const before = await fs.readFile(settingsFile, 'utf8');
    for (const invalid of [
        { resources: {} }, { resources: [null] }, { resources: [{ id: 'blank' }] },
        { resources: [base, base] }, { resources: [base, { ...base, id: 'other', appSecret: 'invalid-nested' }] },
        { resources: [base, { ...base, id: 'other', documentUrl: 'https://example.com/base/disallowed' }] },
        { resources: [{ ...base, id: '../bad' }] }, { resources: [{ ...base, tableId: null }] },
        { resources: [base], documentUrl: base.documentUrl }, { expectedResources: [] }
    ]) {
        assert.equal((await a.patch({ ...invalid, appId: 'cli_rejected' })).status, 400);
    }
    assert.equal(await fs.readFile(settingsFile, 'utf8'), before);
    const many = Array.from({ length: 120 }, (_, i) => ({ ...base, id: 'id' + i, tableId: 'tbl' + i }));
    assert.deepEqual((await (await b.patch({ expectedResources: expected, resources: many })).json()).resources, many);
    assert.equal((await a.patch({ expectedResources: many, resources: [] })).status, 200);
});

test('checks drafts and stored credentials without persisting edits or disclosing secrets and records', async (t) => {
    const { settingsDir, settingsFile, open } = await fixture(t);
    const credentialsUsed = [];
    const recordPaths = [];
    const upstream = async (url, options) => {
        const { pathname } = new URL(url);
        if (pathname === '/oauth/v3/token') {
            const credentials = new URLSearchParams(options.body);
            credentialsUsed.push([credentials.get('client_id'), credentials.get('client_secret')]);
            return Response.json({ code: 0, access_token: 'qa-private-access-token' });
        }
        recordPaths.push(pathname);
        return Response.json({ code: 0, data: { total: 1, has_more: false, items: [{ fields: { name: 'qa-private-record' } }] } });
    };
    const draft = {
        appId: 'cli_test', appSecret: 'qa-private-secret_飞书', documentUrl: 'https://mock.feishu.cn/base/base1?table=tbl1'
    };
    const verify = async (response) => {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('access-control-allow-origin'), null);
        const publicResult = await response.json();
        assert.deepEqual(Object.keys(publicResult).sort(), ['message', 'ok']);
        assert.equal(publicResult.ok, true);
        assert.doesNotMatch(publicResult.message, /qa-private/);
    };
    const first = await open(upstream);
    await verify(await first.check(draft));
    await assert.rejects(fs.access(settingsDir), { code: 'ENOENT' });
    assert.equal((await first.patch(draft)).status, 200);
    const beforeTesting = await fs.readFile(settingsFile, 'utf8');
    const second = await open(upstream);
    await verify(await second.check({}));
    await verify(await second.check({ appId: 'cli_override', appSecret: 'qa-private-new', documentUrl: 'https://mock.feishu.cn/base/base2?table=tbl2' }));
    const clear = await second.check({ appSecret: '' });
    assert.equal((await clear.json()).ok, false);
    assert.deepEqual(credentialsUsed, [[draft.appId, draft.appSecret], [draft.appId, draft.appSecret], ['cli_override', 'qa-private-new']]);
    assert.deepEqual(recordPaths, [
        '/open-apis/bitable/v1/apps/base1/tables/tbl1/records/search',
        '/open-apis/bitable/v1/apps/base1/tables/tbl1/records/search',
        '/open-apis/bitable/v1/apps/base2/tables/tbl2/records/search'
    ]);
    assert.equal(await fs.readFile(settingsFile, 'utf8'), beforeTesting);

    const firstLink = { id: 'r1', documentUrl: draft.documentUrl, appToken: 'firstCustomBase', tableId: 'firstCustomTable' };
    const secondLink = { id: 'r2', documentUrl: 'https://mock.feishu.cn/base/base2?table=tbl2', appToken: '', tableId: '' };
    assert.equal((await second.patch({ resources: [firstLink, secondLink] })).status, 200);
    const multiFile = await fs.readFile(settingsFile, 'utf8');
    await verify(await second.check({ documentUrl: secondLink.documentUrl }));
    assert.equal(recordPaths.at(-1), '/open-apis/bitable/v1/apps/base2/tables/tbl2/records/search');
    await verify(await second.check({}));
    assert.equal(recordPaths.at(-1), '/open-apis/bitable/v1/apps/firstCustomBase/tables/firstCustomTable/records/search');
    assert.equal((await second.check({ resources: [secondLink] })).status, 400);
    assert.equal(await fs.readFile(settingsFile, 'utf8'), multiFile);
});

test('only accepts same-origin local JSON posts for a connection test', async (t) => {
    const { settingsDir, open } = await fixture(t);
    let calls = 0;
    const client = await open(async () => { calls++; throw new Error('unexpected upstream request'); });
    const url = client.origin + route + '/test';
    for (const response of await Promise.all([
        client.check({}, { Origin: 'https://foreign.test' }), client.check({}, { 'Sec-Fetch-Site': 'cross-site' }),
        client.check({}, { 'X-Forwarded-Host': 'foreign.test' }),
        fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    ])) {
        assert.equal(response.status, 403);
        assert.equal(response.headers.get('access-control-allow-origin'), null);
        await response.text();
    }
    assert.equal((await client.check({}, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await fetch(url)).status, 405);
    assert.equal((await client.check({ documentUrl: 'https://example.com/base/fake' })).status, 400);
    assert.equal((await client.check({ appId: 'x'.repeat(9000) })).status, 413);
    assert.equal(calls, 0);
    await assert.rejects(fs.access(settingsDir), { code: 'ENOENT' });
});

test('cancels the upstream request when a connection test is closed', { timeout: 6000 }, async (t) => {
    const { open } = await fixture(t);
    let acknowledgeStart;
    let acknowledgeAbort;
    const started = new Promise(resolve => { acknowledgeStart = resolve; });
    const aborted = new Promise(resolve => { acknowledgeAbort = resolve; });
    const client = await open(async (_, options) => {
        acknowledgeStart();
        return new Promise((_, reject) => {
            options.signal.addEventListener('abort', () => {
                acknowledgeAbort();
                reject(options.signal.reason);
            }, { once: true });
        });
    });
    const controller = new AbortController();
    const response = client.check({ appId: 'cli_test', appSecret: 'test', documentUrl: 'https://mock.feishu.cn/base/demo?table=tbl1' }, {}, controller.signal);
    await started;
    controller.abort();
    await assert.rejects(response, { name: 'AbortError' });
    await aborted;
});
