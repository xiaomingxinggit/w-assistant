const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { CollectorServer } = require('../src/collector/server');
const { shops } = require('../src/collector/qianchuan-browser/shop');
const { responseData } = require('../src/collector/qianchuan-browser/product-report');
const { paths, ReportError } = require('../src/collector/qianchuan-browser/network');
const { config: feishuConfig, fakeFeishu } = require('./feishu-fixture');

const route = '/api/qianchuan/collection';
const settings = '/api/settings/playwright';
const date = '2025-02-28';
const range = { startDate: '2025-02-26', endDate: date };
const products = { type: 'products', date, ...range, concurrency: 10, audienceScope: 'groups' };
const live = { type: 'performance', ...range };
const stages = {
    materials: async () => ({
        materials: { ...range, rows: [{ sessionId: 'secret', name: 'ok' }] },
        associations: { items: [] }
    }),
    products: async () => ({ products: { ...range, products: [] } }),
    performance: async () => ({ performance: { ...range, rows: [{ date, time: '00:00:00', cost: 0, gmv: 0, refundRate1h: 0 }] } })
};

function taskPage(host) {
    return Object.assign(new EventEmitter(), {
        url: () => 'https://' + host + '.jinritemai.com/',
        isClosed() { return Boolean(this.closed); },
        updates: [],
        async evaluate(fn, status) {
            if (fn.name === 'renderCollectionStatus') this.updates.push(status);
        }
    });
}

async function fixture(t, overrides = {}, feishu) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-jobs-'));
    let closed = 0, opened = 0, server, origin;
    const deps = {
        connect: async () => {
            opened++;
            return { page: {}, enter: async () => {}, close: async () => closed++ };
        },
        openShops: async () => ({
            order: [...shops], select: async () => ({ account: '45', verify: async () => {} }), restore: async () => {}
        }),
        ...stages, ...overrides
    };
    async function open() {
        server = new CollectorServer({ port: 0, dataDir: dir, settingsDir: dir, browserCollection: deps, feishuFetch: feishu?.fetchImpl });
        if (feishu) {
            const { appId, appSecret, ...target } = feishuConfig;
            server.settings.read = async () => ({
                appId, hasAppSecret: true, resources: [{ id: 'other', tableId: 'unrelated' }, { id: 'ai-data-roster', ...target }]
            });
            server.settings.connectionConfig = async draft => ({ appId, appSecret, ...draft });
        }
        const { port } = await new Promise((resolve, reject) => server.start((err, address) => err ? reject(err) : resolve(address)));
        origin = 'http://127.0.0.1:' + port;
    }
    async function close() {
        await new Promise(resolve => server.stop(resolve));
    }
    await open();
    t.after(async () => {
        await close();
        assert.equal(path.dirname(dir), os.tmpdir());
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const call = (url, data, method = data ? 'POST' : 'GET', headers) => fetch(origin + url, {
        method, headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data)
    });
    async function wait(state) {
        for (let i = 0; i < 150; i++) {
            const value = await (await call(route)).json();
            if (value.state === state) return value;
            await delay(10);
        }
        assert.fail('Expected ' + state + ' got ' + await (await call(route)).text());
    }
    return { call, wait, get server() { return server; }, dir, restart: async () => { await close(); await open(); },
        stats: () => ({ opened, closed }) };
}

function readLog(dir) {
    return fs.readFileSync(path.join(dir, 'logs', 'qianchuan.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
}

function rosterFile() {
    const XLSX = require('xlsx-js-style');
    const book = XLSX.utils.book_new();
    const rows = [['', date], ['直播号', shops[0]], ['时间安排', '主播'], ['', '小林 10:00-11:00']];
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '25年2月');
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

const syncPath = '/api/feishu/sync';

async function waitForSync(call, expected) {
    for (let attempt = 0; attempt < 160; attempt++) {
        const state = await (await call(syncPath)).json();
        if (state.state === expected) return state;
        await delay(20);
    }
    assert.fail('飞书状态异常 ' + await (await call(syncPath)).text());
}

test('飞书独立同步只从同源启动并与采集互斥，重启保留统计且不返回凭证和人员', async t => {
    const api = fakeFeishu();
    const bytes = rosterFile();
    const env = await fixture(t, { downloadRoster: file => fs.promises.writeFile(file, bytes) }, api);
    const { call } = env;
    const start = syncPath + '/start';
    assert.equal((await call(start, {}, 'POST', { Origin: 'https://example.net' })).status, 403);
    assert.equal((await call(syncPath, undefined, 'GET', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await call(start, { file: 'other.xlsx' })).status, 400);
    assert.equal((await call(start, {})).status, 200);
    assert.equal((await call(start, {})).status, 409);
    assert.equal((await call(route + '/start', live)).status, 409);
    const state = await waitForSync(call, 'completed');
    assert.equal(state.last.shifts, 1);
    assert.equal(state.last.sheets, 1);
    assert.equal(state.url, feishuConfig.documentUrl + '?table=' + feishuConfig.tableId);
    assert.equal(env.stats().opened, 0);
    assert.deepEqual(api.files.get('file1'), bytes);
    assert.equal((await call(syncPath + '/workbook', undefined, 'GET', { Origin: 'https://outside.test' })).status, 403);
    assert.equal((await call(syncPath + '/records?file=other')).status, 400);
    assert.deepEqual(Buffer.from(await (await call(syncPath + '/workbook')).arrayBuffer()), bytes);
    const projected = await (await call(syncPath + '/records')).json();
    assert.equal(projected[0].单元格, 'B4');
    assert.equal(projected[0].工作表, '25年2月');
    await env.restart();
    const response = await call(syncPath);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const current = await response.json();
    assert.deepEqual(current.last, state.last);
    assert.doesNotMatch(JSON.stringify(current), /小林|test-secret|test-token|appSecret/);
});

test('飞书双表绑定按应用与子表隔离，链接随原件恢复，所有者不会从接口泄露', async t => {
    const { createHash } = require('node:crypto');
    const api = fakeFeishu();
    const bytes = rosterFile();
    const { call, dir, server } = await fixture(t, { downloadRoster: f => fs.promises.writeFile(f, bytes) }, api);
    const { appId, appToken, tableId } = feishuConfig;
    const key = createHash('sha256').update([appId, appToken, tableId].join('/')).digest('hex');
    const binding = { key, appId, ownerId: 'ou_verified_owner', sheetToken: 'abc', url: 'https://example.feishu.cn/sheets/abc',
        hash: createHash('sha256').update(bytes).digest('hex') };
    const file = path.join(dir, 'feishu-roster-sheet.json');
    fs.writeFileSync(file, JSON.stringify(binding));
    api.override = endpoint => {
        const ok = data => Response.json({ code: 0, data });
        if (endpoint.endsWith('/metas/batch_query')) return ok({ metas: [{ doc_token: 'abc', owner_id: binding.ownerId }] });
        if (endpoint.endsWith('/sheets/query')) return ok({ sheets: [{ sheet_id: 'feb', title: '25年2月', index: 0 }] });
        if (endpoint.includes('/values/')) return ok({ valueRange: { values: [
            ['', date], ['直播号', shops[0]], ['时间安排', '主播'], ['', '小林 10:00-11:00']
        ] } });
    };
    await call(syncPath + '/start', {});
    const state = await waitForSync(call, 'completed');
    assert.equal(state.last.sheetUrl, binding.url);
    assert.deepEqual(state.last.sheetIds, { '25年2月': 'feb' });
    assert.ok(!JSON.stringify(state).includes(binding.ownerId));
    const read = server.settings.read;
    const settings = await read();
    server.settings.read = async () => ({ ...settings, resources: [{ ...settings.resources[1], id: 'added-back' }] });
    assert.equal((await (await call(syncPath)).json()).last?.sheetUrl, binding.url);
    server.settings.read = async () => ({ ...settings, resources: [{ ...settings.resources[1], id: 'added-back', tableId: 'else' }] });
    assert.equal((await (await call(syncPath)).json()).url, '');
    server.settings.read = read;
    fs.writeFileSync(file, JSON.stringify({ ...binding, key: 'different' }));
    const retry = await call(syncPath + '/retry', {});
    assert.equal(retry.status, 400);
    assert.match((await retry.json()).error, /绑定/);
    assert.equal((await (await call(syncPath)).json()).url, '');
});

test('旧版专用链接在原表绑定丢失或应用变化时不再自动写入，只恢复同一应用的旧单表', async t => {
    const api = fakeFeishu();
    const { server, dir } = await fixture(t, {}, api);
    const sync = server.feishuSync;
    const file = path.join(dir, 'feishu-roster.json');
    const original = await sync.destination();
    const settings = await server.settings.read();
    const options = [
        { key: original.key, sheetUrl: 'https://example.feishu.cn/sheets/lost' },
        { key: 'another-key' }
    ];
    for (const history of options) {
        fs.writeFileSync(file, JSON.stringify(history));
        assert.equal(await sync.destination(), null);
    }
    fs.writeFileSync(file, JSON.stringify({ key: original.key }));
    assert.deepEqual(await sync.destination(), original);
    server.settings.read = async () => ({ ...settings, appId: 'cli_another' });
    sync.fromPerformance(require('./feishu-fixture').schedule());
    await sync.operation;
    assert.equal(await sync.destination(), null);
    assert.equal(api.writes.length, 0);
});

test('业绩下载后异步写飞书，失败不阻塞千川，可只重试本地原件，商品采集不触发', async t => {
    const api = fakeFeishu();
    const gate = Promise.withResolvers();
    api.override = async () => {
        await gate.promise;
        return Response.json({ code: 99991672 });
    };
    let downloads = 0;
    const { call, wait } = await fixture(t, { downloadRoster: file => {
        downloads++;
        return fs.promises.writeFile(file, rosterFile());
    } }, api);
    try {
        await call(route + '/start', live);
        await wait('completed');
        assert.equal((await waitForSync(call, 'running')).source, 'performance');
    } finally { gate.resolve(); }
    assert.match((await waitForSync(call, 'failed')).message, /权限/);
    api.override = null;
    assert.equal((await call(syncPath + '/retry', {})).status, 200);
    await waitForSync(call, 'completed');
    assert.equal(api.records.size, 2);
    await call(route + '/start', products);
    await wait('completed');
    assert.equal(downloads, 1);
    assert.equal((await waitForSync(call, 'completed')).source, 'retry');
});

test('取消独立下载以及钉钉失败后手动接续均不向飞书上传', async t => {
    const api = fakeFeishu();
    let aborted = false;
    const { call, wait } = await fixture(t, { async downloadRoster(file, { signal }) {
        if (aborted) throw new ReportError('未登录');
        try { await delay(10000, null, { signal }); } finally { aborted = signal.aborted; }
    } }, api);
    const state = await (await call(syncPath + '/start', {})).json();
    assert.equal(state.state, 'running');
    await delay(80);
    assert.equal((await call(syncPath + '/stop', { id: 'stale' })).status, 409);
    assert.equal((await call(syncPath + '/stop', { id: state.id })).status, 200);
    await waitForSync(call, 'stopped');
    assert.ok(aborted);
    const { id } = await (await call(route + '/start', live)).json();
    await wait('paused');
    await call(route + '/resume', { id, manualRoster: true });
    await wait('completed');
    assert.equal((await waitForSync(call, 'stopped')).id, state.id);
    assert.equal(api.files.size, 0);
});

test('业绩先取得排班再连接千川，同源可读取原件，千川中断后重启不重下，商品不触发钉钉', async t => {
    const bytes = rosterFile();
    const release = Promise.withResolvers();
    let downloads = 0, pause = true;
    const env = await fixture(t, {
        async downloadRoster(file, { progress }) {
            downloads++;
            progress('正在刷新钉钉');
            await release.promise;
            await fs.promises.writeFile(file, bytes);
        },
        async performance() {
            if (pause) throw new ReportError('需要重新登录千川');
            return stages.performance();
        }
    });
    const { call, wait } = env;
    t.after(() => release.resolve());
    const started = await (await call(route + '/start', live)).json();
    assert.equal(started.roster, 'pending');
    await delay(50);
    assert.match((await wait('running')).message, /刷新钉钉/);
    assert.equal(env.stats().opened, 0);
    assert.equal((await call(route + '/start', products)).status, 409);
    release.resolve();
    assert.equal((await wait('paused')).roster, 'synced');
    const url = route + '/schedule';
    assert.equal((await call(url, undefined, 'GET', { Origin: 'https://outside.test' })).status, 403);
    const result = await call(url);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(decodeURIComponent(result.headers.get('x-roster-sheet')), '25年2月');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
    assert.doesNotMatch(fs.readFileSync(path.join(env.dir, 'qianchuan-task.json'), 'utf8'), /小林|roster-|\.xlsx/);
    await env.restart();
    pause = false;
    await call(route + '/resume', { id: started.id });
    await wait('completed');
    await call(route + '/start', products);
    await wait('completed');
    assert.equal(downloads, 1);
});

test('钉钉失败时暂停，继续重试钉钉，只有同一暂停任务可改用本地手选排班', async t => {
    let downloads = 0;
    const env = await fixture(t, {
        async downloadRoster() {
            downloads++;
            throw new ReportError('未找到钉钉主窗口');
        }
    });
    const { call, wait } = env;
    const { id } = await (await call(route + '/start', live)).json();
    const paused = await wait('paused');
    assert.equal(paused.roster, 'pending');
    assert.match(paused.message, /钉钉/);
    assert.equal(env.stats().opened, 0);
    await env.restart();
    assert.equal((await call(route + '/resume', { id })).status, 200);
    await wait('paused');
    assert.equal(downloads, 2);
    assert.equal((await call(route + '/resume', { id: 'old', manualRoster: true })).status, 409);
    assert.equal((await call(route + '/resume', { id, manualRoster: 'yes' })).status, 400);
    assert.equal((await call(route + '/resume', { id, manualRoster: true })).status, 200);
    assert.equal((await wait('completed')).roster, 'manual');
    assert.equal(env.stats().opened, 1);
    assert.equal(downloads, 2);
    assert.equal((await call(route + '/schedule')).status, 204);
});

test('停止同步会取消钉钉并阻止后续三店采集', async t => {
    let aborted = false;
    const env = await fixture(t, {
        async downloadRoster(file, { signal }) {
            try { await delay(5000, undefined, { signal }); }
            finally { aborted = signal.aborted; }
        }
    });
    const { id } = await (await env.call(route + '/start', live)).json();
    await delay(50);
    await env.call(route + '/stop', { id });
    await env.wait('stopped');
    assert.equal(aborted, true);
    assert.equal(env.stats().opened, 0);
    assert.equal(fs.existsSync(path.join(env.dir, 'qianchuan-task.json')), false);
});

test('恢复千川时缓存损坏会重新同步，若钉钉失败仍能在重启后改用手选排班', async t => {
    let downloads = 0, pause = true;
    const env = await fixture(t, {
        async downloadRoster(file) {
            if (++downloads === 2) throw new ReportError('钉钉登录失效');
            await fs.promises.writeFile(file, rosterFile());
        },
        async performance() {
            if (pause) throw new ReportError('千川暂停');
            return stages.performance();
        }
    });
    const { call, wait } = env;
    const { id } = await (await call(route + '/start', live)).json();
    assert.equal((await wait('paused')).roster, 'synced');
    fs.writeFileSync(path.join(env.dir, '全新直播间排班表.xlsx'), 'PK');
    await call(route + '/resume', { id });
    assert.equal((await wait('paused')).roster, 'pending');
    assert.equal(downloads, 2);
    await env.restart();
    pause = false;
    assert.equal((await call(route + '/resume', { id, manualRoster: true })).status, 200);
    await wait('completed');
    await call(route + '/start', live);
    assert.equal((await wait('completed')).roster, 'synced');
    assert.equal((await call(route + '/schedule')).status, 200);
});

test('商品查询无响应时先记录失败再关闭会话，重启和继续后仍能追溯同一任务', async t => {
    const browser = new EventEmitter();
    const page = taskPage('qianchuan');
    page.context = () => ({ browser: () => browser });
    let failed = false;
    const env = await fixture(t, {
        connect: async () => ({
            page, enter: async () => {},
            async close() {
                page.emit('close');
                browser.emit('disconnected');
            }
        }),
        materials: async ctx => {
            if (failed) return stages.materials();
            failed = true;
            ctx.progress('素材 100/123');
            ctx.log?.('query', { source: 'replay', path: paths.material, status: 0, durationMs: 20001, reason: 'timeout' });
            responseData({ status: 0 });
        }
    });
    const { id } = await (await env.call(route + '/start', products)).json();
    assert.equal((await env.wait('paused')).message, '千川查询失败（HTTP 无响应）');
    const rows = readLog(env.dir);
    const events = rows.map(row => row.event);
    assert.equal(events[0], 'start');
    assert.ok(rows.some(row => row.event === 'progress' && row.message === '素材 100/123'));
    const query = rows.find(row => row.event === 'query');
    assert.equal(query.taskId, id);
    assert.equal(query.shopNumber, 1);
    assert.equal(query.stage, '推商品素材');
    assert.equal(query.durationMs, 20001);
    assert.equal(query.reason, 'timeout');
    assert.ok(events.indexOf('query') < events.indexOf('session_close'));
    assert.equal(rows.find(row => row.event === 'session_close').reason, 'error');
    assert.equal(events.at(-1), 'paused');
    assert.match(rows.at(-1).message, /HTTP 无响应/);
    assert.equal(page.listenerCount('close'), 0);
    assert.equal(browser.listenerCount('disconnected'), 0);
    await env.restart();
    await env.call(route + '/resume', { id });
    await env.wait('completed');
    const all = readLog(env.dir);
    assert.ok(all.every(row => row.taskId === id && Number.isFinite(Date.parse(row.time))));
    assert.ok(all.some(row => row.event === 'resume'));
    assert.ok(all.some(row => row.event === 'paused'));
    assert.equal(all.at(-1).event, 'completed');
    assert.ok(!JSON.stringify(all).includes('secret'));
});

test('直播业绩区分采集中页面关闭和程序清理，不落盘异常原文或敏感字段', async t => {
    const browser = new EventEmitter();
    const page = taskPage('qianchuan');
    page.context = () => ({ browser: () => browser });
    const env = await fixture(t, {
        connect: async () => ({ page, enter: async () => {}, close: async () => {} }),
        performance: async ctx => {
            ctx.progress('直播业绩 1/3 天');
            ctx.warn('Cookie: secret');
            page.emit('close');
            browser.emit('disconnected');
            throw new Error('page.goto: https://example.test/?token=secret');
        }
    });
    const { id } = await (await env.call(route + '/start', live)).json();
    await env.wait('paused');
    await env.call(route + '/stop', { id });
    const rows = readLog(env.dir);
    assert.equal(rows.find(row => row.event === 'page_closed').closing, false);
    assert.equal(rows.find(row => row.event === 'disconnected').closing, false);
    assert.equal(rows[0].type, 'performance');
    assert.equal(rows.at(-1).event, 'stopped');
    assert.doesNotMatch(JSON.stringify(rows), /secret|example\.test|Cookie/);
});

test('日志目录不可写时任务仍能完成，轮换只影响本次采集日志', async t => {
    const env = await fixture(t);
    const dir = path.join(env.dir, 'logs');
    fs.writeFileSync(dir, 'blocked');
    await env.call(route + '/start', products);
    await env.wait('completed');
    assert.equal(fs.readFileSync(dir, 'utf8'), 'blocked');
    fs.unlinkSync(dir);
    fs.mkdirSync(dir);
    const file = path.join(dir, 'qianchuan.log');
    fs.writeFileSync(file, 'old');
    fs.truncateSync(file, 5 * 1024 * 1024);
    fs.writeFileSync(file + '.1', 'previous');
    await env.call(route + '/start', products);
    await env.wait('completed');
    assert.equal(fs.statSync(file + '.1').size, 5 * 1024 * 1024);
    assert.equal(readLog(env.dir)[0].event, 'start');
    assert.equal(readLog(env.dir).at(-1).event, 'completed');
});

test('千川等待滑块时并发进度不会覆盖提醒，验证完成继续同一任务', async t => {
    const waiting = Promise.withResolvers();
    const release = Promise.withResolvers();
    const doudian = taskPage('fxg'), report = taskPage('qianchuan');
    const { call, wait } = await fixture(t, {
        async connect() {
            return {
                page: doudian,
                async enter(progress) {
                    progress('正在打开抖店');
                    await new Promise(setImmediate);
                    this.page = report;
                },
                async close() {}
            };
        },
        async materials({ progress, signal }) {
            progress('遇到滑块验证码', true);
            progress('素材人群 1/2');
            waiting.resolve();
            await Promise.race([release.promise, new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))]);
            progress('正在重新核对千川账户', false);
            return stages.materials();
        }
    });
    const { id } = await (await call(route + '/start', products)).json();
    await waiting.promise;
    const task = await wait('running');
    const onScreen = [doudian, report].map(page => page.updates.at(-1));
    release.resolve();
    assert.equal(task.waitingForVerification, true);
    assert.match(task.message, /滑块验证码/);
    const done = await wait('completed');
    assert.equal(done.waitingForVerification, false);
    assert.equal(done.id, id);
    assert.ok(doudian.updates.some(status => status?.message === '正在打开抖店'));
    for (const status of onScreen) {
        assert.deepEqual(status, { title: '千川商品 1/3 店', message: '遇到滑块验证码', state: 'waiting' });
    }
    assert.equal(report.updates.some(status => status?.message === '素材人群 1/2'), false);
    assert.ok(report.updates.some(status => status?.title === '千川商品 3/3 店' && status.state === 'running'));
    for (const page of [doudian, report]) assert.equal(page.updates.at(-1), null);
});

test('直播任务在千川重连后把当前店铺和天数进度发到替换页', async t => {
    const initial = taskPage('qianchuan'), replacement = taskPage('qianchuan');
    const { call, wait } = await fixture(t, {
        async connect() {
            return {
                page: initial, async enter() {}, async close() {},
                async recover() { this.page = replacement; }
            };
        },
        async openShops() {
            return {
                order: [...shops], async reattach() {}, async restore() {},
                select: async () => ({ account: '45', verify: async () => {} })
            };
        },
        async performance({ page, progress }) {
            if (page === initial) {
                initial.closed = true;
                initial.emit('close');
                throw new Error('Target page closed');
            }
            progress('直播业绩 1/3 天');
            await new Promise(setImmediate);
            return stages.performance();
        }
    });
    await call(route + '/start', live);
    await wait('completed');
    const days = replacement.updates.filter(status => status?.message === '直播业绩 1/3 天');
    assert.deepEqual(days.map(status => status.title), ['直播业绩 1/3 店', '直播业绩 2/3 店', '直播业绩 3/3 店']);
    assert.equal(replacement.updates.at(-1), null);
});

test('browser control accepts only same-origin local JSON, never arbitrary parameters or secret reads', async t => {
    const { call, stats } = await fixture(t);
    const r = await call(settings);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { profile: 'Default', hasToken: false });
    const start = route + '/start';
    for (const headers of [{ Origin: 'https://qianchuan.jinritemai.com' }, { 'X-Forwarded-Host': 'localhost' }]) {
        const res = await call(start, products, 'POST', headers);
        assert.equal(res.status, 403);
        assert.equal(res.headers.get('access-control-allow-origin'), null);
    }
    assert.equal((await call(start, products, 'POST', { 'Content-Type': 'text/plain' })).status, 415);
    for (const bad of [{ ...products, url: 'http://127.0.0.1' }, { ...products, date: '2025-02-29' },
        { ...products, concurrency: 11 }, { ...products, date: '2025-02-27' },
        { ...live, startDate: '2025-01-20' }, { ...live, endDate: '2099-01-01' }]) {
        assert.equal((await call(start, bad)).status, 400);
    }
    assert.equal((await call(settings + '/test', { token: 'no' })).status, 400);
    assert.equal((await call(settings, { profile: 'Profile 2' }, 'PATCH')).status, 200);
    assert.deepEqual(stats(), { opened: 0, closed: 0 });
    assert.deepEqual(await (await call(settings + '/test', {})).json(), { ok: true });
    assert.deepEqual(stats(), { opened: 1, closed: 1 });
});

test('restarts paused after a failed plan, resumes from sanitized materials, saves all three kinds', async t => {
    let count = 0, paused = true;
    const env = await fixture(t, {
        materials: async ctx => {
            if (++count === 1) ctx.warn('素材人群明细缺失 1 项');
            return stages.materials();
        },
        products: async () => {
            if (paused) throw new Error('secret diagnostics');
            return stages.products();
        }
    });
    const { call, wait } = env;
    const { id } = await (await call(route + '/start', products)).json();
    const status = await wait('paused');
    assert.equal(JSON.stringify(status).includes('secret'), false);
    assert.equal(env.server.store.qianchuan.list().length, 0);
    assert.ok(!fs.readFileSync(path.join(env.dir, 'qianchuan-task.json'), 'utf8').includes('secret'));
    await env.restart();
    assert.equal((await wait('paused')).id, id);
    assert.deepEqual(env.stats(), { opened: 1, closed: 1 });
    paused = false;
    assert.equal((await call(route + '/resume', { id })).status, 200);
    const finished = await wait('completed');
    assert.deepEqual(finished.warnings, ['素材人群明细缺失 1 项']);
    assert.equal(count, 3);
    assert.equal(env.server.store.qianchuan.list().length, 9);
    assert.equal(fs.existsSync(path.join(env.dir, 'qianchuan-task.json')), false);
});

test('clearing and stopping reject late writes and hold lock until cleanup ends', async t => {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const env = await fixture(t, { materials: async () => { started.resolve(); await release.promise; return stages.materials(); } });
    const { call, wait } = env;
    const { id } = await (await call(route + '/start', products)).json();
    assert.ok(id);
    await started.promise;
    assert.equal((await call(settings + '/test', {})).status, 409);
    assert.equal((await call(route + '/stop', { id: 'other' })).status, 409);
    assert.equal((await call('/api/qianchuan/snapshots', undefined, 'DELETE')).status, 200);
    assert.equal((await call(route + '/start', live)).status, 409);
    release.resolve();
    await wait('stopped');
    assert.equal(env.server.store.qianchuan.list().length, 0);
    assert.equal((await call(route + '/resume', { id })).status, 409);
});

test('live performance retains its original range and retries unsaved shops without recapture', async t => {
    let visits = 0;
    const env = await fixture(t, { performance: async () => { visits++; return stages.performance(); } });
    const store = env.server.store.livePerformance;
    const save = store.save.bind(store);
    store.save = snapshot => {
        if (snapshot.shop === shops[0]) throw new Error('disk full');
        return save(snapshot);
    };
    const { call, wait } = env;
    const { id } = await (await call(route + '/start', live)).json();
    assert.ok(id);
    await wait('paused');
    assert.equal(store.list().length, 2);
    store.save = save;
    await call(route + '/resume', { id });
    await wait('completed');
    assert.equal(visits, 3);
    assert.equal(store.list({ date: range.startDate, ...range }).length, 3);
    assert.deepEqual(env.stats(), { opened: 1, closed: 1 });
});
