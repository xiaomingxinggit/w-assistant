const test = require('node:test');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { CollectorServer } = require('../src/collector/server');

const jobs = '/api/industry/collection';
const reports = '/api/industry/reports';
const settings = '/api/settings/playwright';
const qianchuan = '/api/qianchuan/collection';
const product = { kind: 'product', period: '实时' };
const merchant = { kind: 'merchant', period: '近7天' };
const performance = { type: 'performance', startDate: '2025-01-10', endDate: '2025-01-10' };
const result = {
    shop: 'chikoku官方旗舰店', columns: ['商品名称', '商品ID'],
    rows: [{ label: '1', values: ['=1+1', '9412345678912345678'], extra: 'PRIVATE' }],
    url: 'https://PRIVATE'
};

async function fixture(t, overrides = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'industry-jobs-'));
    let server, origin;
    const sessions = [];
    const drivers = {
        async connect({ profile }) {
            const session = { profile, page: {}, close: async () => { session.closed = true; } };
            sessions.push(session);
            return session;
        },
        async collectRanking({ target }) {
            return target.kind === 'product' ? result : { ...result, columns: ['店铺名称', '店铺ID'] };
        },
        ...overrides
    };
    async function open() {
        server = new CollectorServer({ port: 0, dataDir: dir, settingsDir: dir, browserCollection: drivers });
        const { port } = await new Promise((resolve, reject) =>
            server.start((error, info) => error ? reject(error) : resolve(info)));
        origin = 'http://127.0.0.1:' + port;
    }
    const close = () => new Promise(resolve => server.stop(resolve));
    await open();
    t.after(async () => {
        await close();
        assert.equal(path.dirname(dir), os.tmpdir());
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const call = (route, data, headers, method = data ? 'POST' : 'GET') => fetch(origin + route, {
        method, headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data)
    });
    const json = async (...args) => {
        const response = await call(...args);
        assert.equal(response.status, 200, args[0]);
        return response.json();
    };
    async function wait(state, route = jobs) {
        for (let i = 0; i < 150; i++) {
            const status = await json(route);
            if (status.state === state) return status;
            await delay(10);
        }
        assert.fail('Expected ' + state + ', got ' + JSON.stringify(await json(route)));
    }
    return { call, json, sessions, wait, archive: server.industry.reports, restart: async () => { await close(); await open(); } };
}

test('内置榜单使用当前店铺或默认首店，验证时展示采集页，结束自动关闭', async () => {
    const { BrowserOperations } = require('../src/collector/browser-operations');
    const { IndustryTasks } = require('../src/collector/industry/tasks');
    const { shops } = require('../src/collector/qianchuan-browser/shop');
    for (const profile of [shops[2], 'shared']) {
        const events = [];
        const shop = profile === 'shared' ? shops[0] : profile;
        const page = {};
        const browser = new BrowserOperations('', () => assert.fail('不应连接扩展'), {
            state: () => ({ active: 2, tabs: [{ id: 2, profile }] }),
            async open(active) {
                events.push(active);
                return { page, show: target => events.push(target), resume: () => events.push('resume'), close: async () => events.push('close') };
            }
        });
        const tasks = new IndustryTasks({ save: () => 'report' }, browser, async ({ expectedShop, progress }) => {
            assert.equal(expectedShop, shop);
            progress('请完成验证', true);
            progress('已验证', false);
            return { ...result, shop };
        });
        tasks.start(product);
        await browser.operation;
        assert.equal(tasks.view().state, 'completed', tasks.view().message);
        assert.deepEqual(events, [shop, page, 'resume', 'close']);
    }
});

test('行业榜单等待滑块时保留任务，停止后立即清除验证提醒', async t => {
    const waiting = Promise.withResolvers();
    const updates = [];
    const { json, wait } = await fixture(t, {
        async connect() {
            const page = Object.assign(new EventEmitter(), {
                url: () => 'https://compass.jinritemai.com/shop',
                isClosed: () => false,
                async evaluate(fn, status) {
                    if (fn.name === 'renderCollectionStatus') updates.push(status);
                }
            });
            return { page, async close() {} };
        },
        async collectRanking({ signal, progress }) {
            progress('第 1/2 页 已采集 20/40 条');
            await new Promise(setImmediate);
            progress('遇到滑块验证码', true);
            progress('第 2/2 页 已采集 40/40 条');
            waiting.resolve();
            await delay(5000, null, { signal });
        }
    });
    const { id } = await json(jobs + '/start', merchant);
    await waiting.promise;
    const task = await json(jobs);
    const onScreen = updates.at(-1);
    assert.equal(task.state, 'running');
    assert.equal(task.waitingForVerification, true);
    assert.equal((await json(jobs + '/stop', { id })).waitingForVerification, false);
    assert.equal((await wait('stopped')).waitingForVerification, false);
    assert.ok(updates.some(status => status?.state === 'running' && status.message === '第 1/2 页 已采集 20/40 条'));
    assert.deepEqual(onScreen, { title: '商家榜 近7天', message: '遇到滑块验证码', state: 'waiting' });
    assert.equal(updates.at(-1), null);
});

test('industry tasks reject foreign requests and extra parameters before connecting', async t => {
    const { call, sessions } = await fixture(t);
    for (const [url, body] of [[jobs], [reports], [jobs + '/start', product]]) {
        for (const headers of [{ Origin: 'https://example.org' }, { 'X-Forwarded-Host': 'localhost' }]) {
            const response = await call(url, body, headers);
            assert.equal(response.status, 403);
            assert.equal(response.headers.get('access-control-allow-origin'), null);
        }
    }
    assert.equal((await call(jobs + '/start', product, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await call(reports + '?file=x')).status, 400);
    for (const body of [
        { ...merchant, period: '实时' }, { ...product, shop: result.shop }, { ...product, url: 'PRIVATE' },
        { ...merchant, board: '总榜' }, { ...product, board: 'PRIVATE' },
        { ...merchant, carrier: '商品卡' }, { ...merchant, carrier: 'PRIVATE' }, { ...product, carrier: '不限' }
    ]) {
        const response = await call(jobs + '/start', body);
        assert.equal(response.status, 400);
        assert.doesNotMatch(await response.text(), /PRIVATE/);
    }
    assert.equal(sessions.length, 0);
});

test('子榜贯穿配对、采集、重启后的历史、预览和导出，旧请求仍为商品卡榜', async t => {
    const captured = [];
    const { call, json, wait, restart } = await fixture(t, {
        async collectRanking({ target }) {
            captured.push(target.board);
            return result;
        }
    });
    const html = await (await call('/')).text();
    assert.match(html, /data-boards="总榜,搜索榜,直播榜,商品卡榜,达人带货榜,短视频榜,实时爆品挖掘榜,退后购买榜,同行低退榜"/);
    for (const input of [product, { ...product, board: '直播榜' }]) {
        const board = input.board ?? '商品卡榜';
        assert.equal((await json(jobs + '/start', input)).job.board, board);
        const completed = await wait('completed');
        assert.equal(completed.job.board, board);
        assert.equal(captured.at(-1), board);
    }
    await restart();
    const history = (await json(reports)).reports;
    assert.deepEqual(history.map(item => item.board), ['直播榜', '商品卡榜']);
    const url = reports + '/' + history[0].id;
    assert.equal((await json(url)).board, '直播榜');
    assert.equal((await json(url + '/json')).board, '直播榜');
    const filename = (await call(url + '/csv')).headers.get('content-disposition');
    assert.match(decodeURIComponent(filename), /直播榜/);
});

test('商家新任务按不限采集，重启后历史、预览、导出均区分旧商品卡记录', async t => {
    let captured;
    const { call, json, wait, archive, restart } = await fixture(t, {
        async collectRanking({ target }) {
            captured = target;
            return { ...result, columns: ['店铺名称', '店铺ID'] };
        }
    });
    const start = await json(jobs + '/start', merchant);
    assert.equal(start.job.carrier, '不限');
    const done = await wait('completed');
    assert.equal(captured.carrier, '不限');
    assert.equal(done.job.carrier, '不限');
    const { id, carrier, ...legacy } = archive.read(done.reportId);
    assert.equal(carrier, '不限');
    const legacyId = archive.save(legacy);
    await restart();
    const history = (await json(reports)).reports;
    for (const [reportId, expected] of [[legacyId, '商品卡'], [id, '不限']]) {
        assert.equal(history.find(item => item.id === reportId).carrier, expected);
        const url = reports + '/' + reportId;
        assert.equal((await json(url)).carrier, expected);
        const download = await call(url + '/json');
        assert.equal((await download.json()).carrier, expected);
        const csv = await call(url + '/csv');
        assert.equal((await csv.text()).split('\r\n')[0], '排名,店铺名称,店铺ID');
        for (const file of [download, csv]) {
            assert.ok(decodeURIComponent(file.headers.get('content-disposition')).includes(expected));
        }
    }
});

test('pairing across Beijing midnight selects the new day and freezes it for all pages', async t => {
    const midnight = Date.parse('2026-12-31T16:00:00Z');
    let now = midnight - 1;
    t.mock.method(Date, 'now', () => now);
    let captured;
    const { json, wait } = await fixture(t, {
        async connect() {
            now = midnight;
            return { page: {}, async close() {} };
        },
        async collectRanking({ target }) {
            captured = target;
            now += 86400000;
            return result;
        }
    });
    const start = await json(jobs + '/start', product);
    assert.equal(start.job.from, '2026-12-31');
    const done = await wait('completed');
    assert.equal(captured.from, '2027-01-01');
    assert.equal(done.job.from, '2027-01-01');
    assert.equal((await json(reports + '/' + done.reportId)).to, '2027-01-01');
});

test('罗盘未发布昨日榜单时，任务、历史与导出使用实际统计日期', async t => {
    t.mock.method(Date, 'now', () => Date.parse('2026-12-12T17:05:00Z'));
    const { json, wait, call } = await fixture(t, {
        async collectRanking({ onRange }) {
            onRange({ from: '2026-12-11', to: '2026-12-11' });
            return { ...result, columns: ['店铺名称', '店铺ID'] };
        }
    });
    const { job } = await json(jobs + '/start', { kind: 'merchant', period: '近1天' });
    assert.equal(job.to, '2026-12-12');
    const done = await wait('completed');
    assert.equal(done.job.to, '2026-12-11');
    assert.equal(done.job.carrier, '不限');
    assert.equal((await json(reports)).reports[0].from, '2026-12-11');
    assert.equal((await json(reports + '/' + done.reportId)).to, '2026-12-11');
    const csv = await call(reports + '/' + done.reportId + '/csv');
    assert.match(csv.headers.get('content-disposition'), /2026-12-11_2026-12-11/);
});

test('each successful capture survives restart with only visible fields and safe CSV and JSON exports', async t => {
    const { call, json, wait, sessions, restart } = await fixture(t);
    await json(settings, { profile: 'Profile 2' }, {}, 'PATCH');
    const ids = [];
    for (const query of [product, merchant, product]) {
        const { job, state } = await json(jobs + '/start', query);
        assert.equal(state, 'running');
        assert.equal(job.period, query.period);
        const status = await wait('completed');
        assert.ok(status.reportId);
        ids.push(status.reportId);
        assert.ok(sessions.at(-1).closed);
        assert.equal(sessions.at(-1).profile, 'Profile 2');
    }
    assert.equal(new Set(ids).size, 3);
    await restart();
    const history = (await json(reports)).reports;
    assert.deepEqual(history.map(entry => entry.id), ids.slice().reverse());
    assert.deepEqual(history.map(entry => entry.kind), ['product', 'merchant', 'product']);
    assert.ok(history.every(entry => !entry.rows && !entry.columns && entry.rowCount === 1));
    const path = reports + '/' + ids[0];
    const preview = await json(path);
    assert.deepEqual(preview.rows[0].values, result.rows[0].values);
    assert.doesNotMatch(JSON.stringify(preview), /PRIVATE/);
    const csv = await call(path + '/csv');
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.match(csv.headers.get('content-disposition'), /attachment;.*\.csv/);
    assert.match(await csv.text(), /1,'=1\+1,'9412345678912345678/);
    const download = await call(path + '/json');
    assert.match(download.headers.get('content-disposition'), /attachment;.*\.json/);
    assert.deepEqual((await download.json()).rows, preview.rows);
    assert.equal((await call(reports + '/invalid')).status, 404);
    assert.equal((await call(path, undefined, { Origin: 'https://example.org' })).status, 403);
});

test('industry collection holds the shared browser until cleanup and discards results after stop', async t => {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const { call, json, wait, sessions } = await fixture(t, {
        async collectRanking({ progress }) {
            progress('第 1 页');
            started.resolve();
            await release.promise;
            return result;
        }
    });
    try {
        const { id } = await json(jobs + '/start', product);
        await started.promise;
        assert.equal((await json(jobs)).message, '第 1 页');
        assert.equal((await call(jobs + '/stop', { id: 'other' })).status, 409);
        assert.equal((await call(settings, { profile: 'Default' }, {}, 'PATCH')).status, 409);
        assert.equal((await call(settings + '/test', {})).status, 409);
        assert.equal((await call(jobs + '/start', merchant)).status, 409);
        assert.equal((await json(jobs + '/stop', { id })).state, 'stopping');
        assert.equal((await call(qianchuan + '/start', performance)).status, 409);
    } finally { release.resolve(); }
    await wait('stopped');
    assert.ok(sessions[0].closed);
    assert.deepEqual((await json(reports)).reports, []);
    assert.equal((await json(settings + '/test', {})).ok, true);
});

test('a paused Qianchuan task survives industry failure, and active Qianchuan blocks rankings', async t => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const { json, call, wait } = await fixture(t, {
        async connect() {
            return {
                async enter() { entered.resolve(); await release.promise; throw new Error('PRIVATE'); },
                async close() {}, page: {}
            };
        },
        async collectRanking() { throw new Error('PRIVATE'); }
    });
    const { id } = await json(qianchuan + '/start', performance);
    try {
        await entered.promise;
        assert.equal((await call(jobs + '/start', merchant)).status, 409);
    } finally { release.resolve(); }
    await wait('paused', qianchuan);
    await json(jobs + '/start', product);
    assert.doesNotMatch(JSON.stringify(await wait('failed')), /PRIVATE/);
    assert.deepEqual((await json(reports)).reports, []);
    assert.equal((await json(qianchuan)).id, id);
    assert.equal((await json(qianchuan + '/stop', { id })).state, 'stopped');
});
