const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CollectorServer } = require('../src/collector/server');

async function fixture(t, drivers) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-setup-'));
    const server = new CollectorServer({ dataDir: dir, settingsDir: dir, port: 0, browserCollection: {
        openLiveBrowser: async () => {}, ...drivers
    } });
    t.after(async () => {
        await new Promise(resolve => server.stop(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    const origin = 'http://127.0.0.1:' + port;
    const request = (body, headers, suffix = '') => fetch(origin + '/api/control/browser-setup' + suffix, {
        method: body ? 'POST' : 'GET', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body)
    });
    return { request, server, origin };
}

test('三个浏览器都从当前总控端口读取同一份本地油猴脚本', async t => {
    const addresses = [];
    const { request, origin } = await fixture(t, {
        openInstallPage: async (browser, kind, address) => addresses.push(address)
    });
    assert.deepEqual(await (await request({ kind: 'userscript' })).json(), { failed: [] });
    assert.equal(addresses.length, 3);
    for (const bound of addresses) assert.equal('http://' + bound?.address + ':' + bound?.port, origin);

    const response = await fetch(origin + '/douyin_sentinel.user.js');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/src/douyin_sentinel.user.js'), 'utf8');
    assert.equal(await response.text(), source);
});

test('本地油猴脚本仅支持固定路径的本机读取，允许油猴扩展获取安装源', async t => {
    const { origin } = await fixture(t, {});
    const url = origin + '/douyin_sentinel.user.js';
    const extension = { Origin: 'moz-extension://39185d60-1938-4e6c-9cb6-9ebe561a7419' };
    assert.equal((await fetch(url, { headers: extension })).status, 200);
    assert.equal((await fetch(url, { headers: { Origin: 'https://example.org' } })).status, 403);
    assert.equal((await fetch(url, { headers: { 'X-Forwarded-Host': 'other.example' } })).status, 403);
    assert.equal((await fetch(url + '?file=other')).status, 400);
    assert.equal((await fetch(url, { method: 'POST' })).status, 405);
});

test('检测不启动浏览器，部分安装页打开失败不影响其余浏览器和直播状态', async t => {
    const opened = [];
    const extensions = { chrome: { state: 'installed', version: '0.7.0' }, edge: { state: 'missing' }, firefox: { state: 'unsupported' } };
    const { request, server } = await fixture(t, {
        checkPlaywrightExtensions: async () => extensions,
        openInstallPage: async (browser, kind) => {
            opened.push([browser, kind]);
            if (browser === 'chrome') throw new Error('Private profile path');
        }
    });
    const before = server.liveMonitor.view();
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), extensions);
    assert.equal(opened.length, 0);
    assert.deepEqual(await (await request({ kind: 'userscript' })).json(), { failed: ['chrome'] });
    assert.deepEqual(opened, [['chrome', 'userscript'], ['edge', 'userscript'], ['firefox', 'userscript']]);
    assert.deepEqual(await (await request({ kind: 'playwright', browser: 'edge' })).json(), { failed: [] });
    assert.deepEqual(opened.slice(3), [['edge', 'playwright']]);
    assert.deepEqual(server.liveMonitor.view(), before);
});

test('拒绝跨站访问、任意网址、Firefox 商店和未知安装目标', async t => {
    const opened = [];
    const { request } = await fixture(t, { openInstallPage: async browser => opened.push(browser) });
    const foreign = { Origin: 'https://other.example' };
    const install = { kind: 'userscript' };
    assert.equal((await request(undefined, foreign)).status, 403);
    assert.equal((await request(install, foreign)).status, 403);
    assert.equal((await request(install, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await request(install, {}, '?url=extra')).status, 400);
    for (const body of [{}, { ...install, browser: 'chrome' }, { ...install, url: 'https://other.example/' },
        { kind: 'playwright' }, { kind: 'playwright', browser: 'firefox' }, { kind: 'playwright', browser: 'toString' },
        { kind: 'playwright', browser: 'edge', args: [] }, { kind: 'other' }]) {
        assert.equal((await request(body)).status, 400);
    }
    assert.equal(opened.length, 0);
});
