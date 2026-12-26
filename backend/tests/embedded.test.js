const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { accepts, allowRequest, displayUrl, publicUrl, allowPublicRequest } = require('../src/presentation/browser/navigation');

test('内置店铺页只允许业务 HTTPS 域名和空白页，不向总控回传查询和片段', () => {
    for (const site of ['fxg.jinritemai.com', 'compass.jinritemai.com', 'qianchuan.jinritemai.com',
        'sso.douyin.com', 'passport.oceanengine.com']) {
        const link = 'https://' + site + '/home?token=secret#personal';
        assert.ok(accepts(link));
        assert.equal(displayUrl(link), 'https://' + site + '/home');
    }
    assert.ok(accepts('about:blank'));
    assert.equal(displayUrl('about:blank'), '');
    for (const link of ['https://jinritemai.com.example.com', 'https://badjinritemai.com', 'https://user@douyin.com',
        'https://douyin.com:8888', 'http://fxg.jinritemai.com', 'file:///style', 'data:text/html,123', 'javascript:alert(1)']) {
        assert.equal(accepts(link), false);
        assert.equal(allowRequest(link, 'mainFrame'), false);
    }
});

test('业务页资源允许 CDN 和媒体，禁止本机总控、外部协议及回环服务', () => {
    for (const url of ['https://cdn.example.com/icon', 'wss://ws.example.com', 'blob:https://douyin.com/1', 'data:image/png,x']) {
        assert.ok(allowRequest(url, 'other'));
    }
    for (const url of ['bytedance://dispatch_message/', 'custom:app', 'ws://localhost:28888', 'http://127.1/api',
        'https://127.0.0.1/', 'https://0.0.0.0/', 'https://[::1]/', 'wss://[::ffff:127.0.0.1]/', 'https://app.localhost./']) {
        assert.equal(allowRequest(url, 'other'), false);
    }
});

test('独立浏览仅接受公网 HTTPS 地址，阻止解析到内网的页面和资源', async () => {
    assert.equal(publicUrl('example.org/x', true).href, 'https://example.org/x');
    for (const link of ['http://example.org', 'https://example.org:1234', 'https://admin@example.org',
        '10.0.0.1', 'localhost', 'example.local', 'https://[::1]/']) assert.ok(!publicUrl(link, true));
    const store = { resolveHost: async () => ({ endpoints: [{ address: '1.1.1.1' }] }) };
    assert.ok(await allowPublicRequest(store, 'https://example.org', 'mainFrame'));
    for (const address of ['192.168.1.60', '10.0.0.1', '127.0.0.1', '::1', 'fe80::1', '::ffff:127.0.0.1']) {
        const mixed = { resolveHost: async () => ({ endpoints: [{ address }, { address: '1.1.1.1' }] }) };
        assert.ok(!await allowPublicRequest(mixed, 'https://example.org', 'mainFrame'));
        assert.ok(!await allowPublicRequest(mixed, 'wss://example.org', 'other'));
    }
});

test('多页弹窗按出现顺序先落盘，仅采纳结构白名单，存储失败不准清理', async t => {
    const { OverlayArchive } = require('../src/presentation/browser/overlays');
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-overlay-'));
    t.after(() => fs.rm(directory, { force: true, recursive: true }));
    const archive = new OverlayArchive(directory);
    const meta = { source: 'task', site: 'fxg.jinritemai.com', profile: 'private-name' };
    const sample = { kind: 'dialog', guard: 'none', width: 460, height: 302, buttons: 1, hasMask: true, text: 'private' };
    const record = data => archive.record(meta, data);
    assert.deepEqual(await Promise.all([record(sample), record({ ...sample, guard: 'auth' })]), [true, true]);
    assert.equal(await record({ ...sample, guard: 'private' }), false);
    assert.equal(await record({ ...sample, buttons: ['private'] }), false);
    const contents = await fs.readFile(path.join(directory, 'overlay-samples.jsonl'), 'utf8');
    assert.doesNotMatch(contents, /private/);
    assert.deepEqual(contents.trim().split('\n').map(line => JSON.parse(line).guard), ['none', 'auth']);
    const blocked = new OverlayArchive(path.join(directory, 'overlay-samples.jsonl'));
    assert.equal(await blocked.record(meta, sample), false);
});
