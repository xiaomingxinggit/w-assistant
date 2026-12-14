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
const { paths } = require('../src/collector/qianchuan-browser/network');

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

async function fixture(t, overrides = {}) {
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
        server = new CollectorServer({ port: 0, dataDir: dir, settingsDir: dir, browserCollection: deps });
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
