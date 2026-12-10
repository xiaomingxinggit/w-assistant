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
const blank = { appId: '', hasAppSecret: false, documentUrl: '', appToken: '', tableId: '' };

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
    async function open() {
        const server = new CollectorServer({ port: 0, settingsDir, dataDir: path.join(root, `data-${servers.length}`) });
        servers.push(server);
        const { host, port } = await new Promise((resolve, reject) => server.start((error, address) => error ? reject(error) : resolve(address)));
        const origin = `http://${host}:${port}`;
        return {
            server, origin,
            get: (headers) => fetch(origin + route, { headers }),
            patch: (body, headers = {}) => fetch(origin + route, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body)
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
    const firstSettings = { ...blank, appId: 'cli_demo', hasAppSecret: true, documentUrl };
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
    assert.deepEqual(await (await second.patch({ appToken: 'app_demo', tableId: 'tbl_demo' })).json(), {
        ...firstSettings, appToken: 'app_demo', tableId: 'tbl_demo'
    });
    assert.deepEqual(JSON.parse(await fs.readFile(settingsFile, 'utf8')).secret, stored.secret);
    const wiki = 'https://dept.example.feishu.cn/wiki/wiki_demo?table=tbl_another';
    const cleared = await second.patch({ documentUrl: wiki, appSecret: '' });
    assert.deepEqual(await cleared.json(), { ...firstSettings, hasAppSecret: false, documentUrl: wiki, appToken: 'app_demo', tableId: 'tbl_demo' });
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
    const final = { ...blank, documentUrl: 'https://team.feishu.cn/base/Doc_demo-0' };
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
    assert.deepEqual(await (await two.get()).json(), Object.assign({}, blank, ...changes));
    assert.deepEqual(await fs.readdir(settingsDir), ['feishu.json']);
});

test('defaults to the Windows current-user settings directory independently of the data directory', { skip: process.platform !== 'win32' }, () => {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    assert.equal(new FeishuSettings().directory, path.join(appData, 'w-assistant', 'settings'));
});
