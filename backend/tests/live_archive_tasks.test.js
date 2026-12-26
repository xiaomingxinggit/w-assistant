const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { BrowserOperations } = require('../src/collector/browser-operations');
const { ReportError } = require('../src/collector/qianchuan-browser/network');
const { shops } = require('../src/collector/qianchuan-browser/shop');
const { LiveArchive } = require('../src/collector/live-archive/tasks');
const { reader } = require('../src/collector/live-archive/collect');
const { CollectorServer } = require('../src/collector/server');
const { shop, sample } = require('./live_archive_fixture');
const { parseRoom } = require('../src/collector/live-archive/report');

const input = { from: '2026-11-02', to: '2026-11-03', shops };
const owner = { appId: 'cli_demo', ownerId: 'ou_test_owner_1234567',
    workspace: { folderToken: 'archive', folderUrl: 'https://demo.feishu.cn/drive/folder/archive' } };
async function harness(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-archive-task-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const { appId } = owner;
    const settings = { directory, read: async () => ({ appId, hasAppSecret: true }) };
    await fs.writeFile(path.join(directory, 'feishu-roster-sheet.json'), JSON.stringify({ version: 2, ...owner }));
    const browser = new BrowserOperations(directory);
    const liveMonitor = { root: directory, view: () => ({ sessions: {} }) };
    const open = [], close = [], stored = [];
    const drivers = {
        async open({ shop }) {
            open.push(shop);
            return { page: {}, close: async () => { close.push(shop); } };
        },
        async collect({ shop: name, days, progress, previous, saveRoom }) {
            assert.equal(days.length, 2);
            progress('采集场次', { sessions: 1, products: 3 });
            const row = parseRoom(shop, sample());
            if (!await previous(row.summary.场次ID)) await saveRoom(row);
            return [row];
        },
        async sync({ shop, rows }) {
            stored.push(shop);
            return { sessions: rows.length, products: rows[0].products.length, created: 4, updated: 0 };
        }
    };
    const create = () => new LiveArchive({ browser, settings, liveMonitor, drivers });
    return { create, settings, browser, liveMonitor, drivers, open, close, stored };
}

test('内置归档复用店铺登录态，登录和验证码时显示当前任务页，完成后释放任务组', async t => {
    const h = await harness(t);
    delete h.liveMonitor.root;
    delete h.drivers.open;
    const events = [];
    let login = true, captcha = true;
    const page = Object.assign(new EventEmitter(), {
        async addInitScript() {},
        async goto(url) { this.location = url; },
        url() { return this.location; },
        isClosed() { return false; },
        locator: () => ({ first() { return this; }, async isVisible() { return captcha; } }),
        async evaluate(fn) {
            if (fn.name === 'inspectOverview') return login ? { login: true } : { shop };
            if (fn.name === 'fetchReport') return { status: 200, st: 0, data: { done: true } };
        }
    });
    h.liveMonitor.embedded = {
        async open(profile, signal) {
            assert.equal(profile, shop);
            signal.throwIfAborted();
            return {
                page,
                show(current) {
                    assert.equal(current, page);
                    events.push(login ? 'login' : 'captcha');
                    if (login) login = false;
                    else captcha = false;
                },
                resume() { events.push('resume'); },
                async close() { events.push('close'); }
            };
        }
    };
    const { collect } = h.drivers;
    h.drivers.collect = async ctx => {
        assert.equal(ctx.page, page);
        assert.equal(page.url(), 'https://compass.jinritemai.com/shop/live-overview');
        const read = reader({ ...ctx, interval: 0 });
        assert.deepEqual(await read('/compass_api/shop/live/live_overview/author_list_v2', {}), { done: true });
        return collect(ctx);
    };
    const task = h.create();
    await task.start({ ...input, shops: [shop] });
    await task.operation;
    const result = await task.view();
    assert.equal(result.state, 'completed', result.items[0].message);
    assert.deepEqual(events, ['login', 'resume', 'captcha', 'resume', 'close']);
    assert.deepEqual(h.stored, [shop]);
});

test('未绑定专用目录或目录链接不符时不启动采集，也不显示其他目录的店铺链接', async t => {
    const h = await harness(t);
    const task = h.create();
    const file = path.join(h.settings.directory, 'feishu-roster-sheet.json');
    const binding = { ...owner, shop, ready: true, appToken: 'fake', url: 'https://demo.feishu.cn/base/fake',
        tables: { data: 'dat', product: 'pro' } };
    await fs.mkdir(path.dirname(task.file));
    await fs.writeFile(path.join(path.dirname(task.file), shop + '.json'), JSON.stringify(binding));
    assert.equal((await task.view()).destinations[shop].dataUrl, binding.url + '?table=dat');
    for (const workspace of [undefined, { ...owner.workspace, folderToken: 'other' }]) {
        await fs.writeFile(file, JSON.stringify({ version: 2, ...owner, workspace }));
        await assert.rejects(task.start(input), /接收|目录|文件夹/);
        assert.deepEqual((await task.view()).destinations, {});
    }
    await fs.writeFile(file, JSON.stringify({ version: 2, ...owner,
        workspace: { folderToken: 'other', folderUrl: 'https://demo.feishu.cn/drive/folder/other' } }));
    assert.deepEqual((await task.view()).destinations, {});
    assert.deepEqual(h.open, []);
});

test('三店同时运行，店铺独立释放窗口，失败后跨进程恢复只补未完成的店', async t => {
    const h = await harness(t);
    const task = h.create();
    const { collect } = h.drivers;
    const gate = Promise.withResolvers();
    h.drivers.collect = async ctx => {
        if (h.open.length === 3) gate.resolve();
        await gate.promise;
        const rows = await collect(ctx);
        if (ctx.shop === shop) throw new ReportError('模拟断开');
        return rows;
    };
    const first = await task.start(input);
    assert.equal(first.state, 'running');
    assert.throws(() => h.browser.assertFree());
    await assert.rejects(task.start(input));
    await task.operation;
    const result = await task.view();
    assert.deepEqual([result.state, result.items.filter(i => i.state === 'completed').length], ['failed', 2]);
    assert.deepEqual(h.close.sort(), [...shops].sort());
    h.browser.assertFree();
    h.drivers.collect = async ctx => {
        assert.equal(ctx.shop, shop);
        assert.ok(await ctx.previous(sample().room.live_room_id));
        return collect(ctx);
    };
    const resume = h.create();
    await resume.resume(first.id);
    await resume.operation;
    assert.deepEqual([h.open.length, h.close.length, h.stored.length], [4, 4, 3]);
    const final = await resume.view();
    assert.equal(final.state, 'completed');
    assert.doesNotMatch(JSON.stringify(final), /ou_test|cli_demo|wa:item|直播标题/);
    await assert.rejects(resume.resume(first.id));
    await fs.rm(resume.file);
    assert.equal((await resume.view()).state, 'idle');
});

test('验证码期间可以停止，关闭自己的窗口，拒绝过期请求和占用中的直播间', async t => {
    const h = await harness(t);
    const gate = Promise.withResolvers();
    h.drivers.collect = async ({ signal, progress }) => {
        progress('等待验证', { waitingForVerification: true });
        gate.resolve();
        await delay(10000, null, { signal });
    };
    const task = h.create();
    const single = { ...input, shops: [shop] };
    const first = await task.start(single);
    await gate.promise;
    assert.equal((await task.view()).waitingForVerification, true);
    await assert.rejects(task.stop('other'));
    await task.stop(first.id);
    await task.operation;
    const view = await task.view();
    assert.equal(view.state, 'stopped');
    assert.equal(view.waitingForVerification, false);
    assert.deepEqual(h.close, [shop]);
    assert.equal(h.stored.length, 0);
    h.liveMonitor.view = () => ({ config: { shops: { chrome: shop } }, sessions: { chrome: { state: 'monitoring' } } });
    await assert.rejects(task.start(single), /直播监控|正在使用/);
});

test('仅同源总控可启动直播大屏同步，禁止经请求传入任意地址、账号或接收人', async t => {
    const { settings, drivers } = await harness(t);
    const server = new CollectorServer({ port: 0, settingsDir: settings.directory, dataDir: settings.directory,
        browserCollection: { liveArchive: drivers } });
    server.settings.read = settings.read;
    const info = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    t.after(() => new Promise(resolve => server.stop(resolve)));
    const origin = 'http://127.0.0.1:' + info.port;
    const url = origin + '/api/feishu/live';
    const start = (body, from = origin) => fetch(url + '/start', {
        method: 'POST', headers: { origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal((await start(input, 'https://example.com')).status, 403);
    assert.equal((await start({ ...input, ownerId: 'other' })).status, 400);
    assert.equal((await start({ ...input, endpoint: 'http://untrusted.test' })).status, 400);
    assert.equal((await start(input)).status, 200);
    await server.liveArchive.operation;
    const response = await fetch(url, { headers: { origin } });
    assert.equal((await response.json()).state, 'completed');
});

test('单店占用只跳过该店，归档期间禁止反向启动相同店铺的监控', async t => {
    const h = await harness(t);
    h.liveMonitor.view = () => ({ config: { shops: { chrome: shop } }, sessions: { chrome: { state: 'ready' } } });
    const task = h.create();
    await task.start(input);
    await task.operation;
    const status = await task.view();
    assert.equal(status.state, 'failed');
    assert.equal(status.items.find(i => i.shop === shop).state, 'failed');
    assert.deepEqual(h.stored.sort(), shops.filter(s => s !== shop).sort());
    const { ManagedLive } = require('../src/collector/managed-live');
    const monitor = new ManagedLive(h.settings.directory, { drivers: {
        launchPersistentContext() { throw Error('不应触发 Chrome'); }
    } });
    let reserved;
    h.drivers.open = async () => {
        await assert.rejects(monitor.start('chrome'), /正在同步|直播大屏/);
        reserved = true;
        return { page: {}, close: async () => {} };
    };
    const archive = new LiveArchive({ settings: h.settings, browser: h.browser, liveMonitor: monitor, drivers: h.drivers });
    await archive.resume(status.id);
    await archive.operation;
    assert.ok(reserved);
    assert.equal((await archive.view()).state, 'completed');
});

test('启动成功时已记录新任务，即刻停止后重开仍可继续新任务', async t => {
    const h = await harness(t);
    const task = h.create();
    await task.start({ ...input, shops: [shop] });
    await task.operation;
    h.drivers.collect = async ({ signal }) => { await delay(2000, null, { signal }); };
    const next = await task.start(input);
    const persisted = JSON.parse(await fs.readFile(task.file, 'utf8'));
    await task.stop(next.id);
    await task.operation;
    assert.equal(persisted.id, next.id);
    const reopened = await h.create().view();
    assert.equal(reopened.id, next.id);
    assert.equal(reopened.state, 'stopped');
});
