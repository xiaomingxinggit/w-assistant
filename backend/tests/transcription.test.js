const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { CollectorServer } = require('../src/collector/server');

const slots = ['chrome', 'edge', 'firefox'];
const targets = slots.map((browser, i) => ({ browser, roomId: String(101 + i) }));

async function until(check) {
    for (let n = 0; n < 300; n++) {
        if (await check()) return;
        await delay(10);
    }
    assert.fail('等待转录状态超时');
}

async function fixture(t, changes = {}, previousDir) {
    const directory = previousDir || fs.mkdtempSync(path.join(os.tmpdir(), '转录-'));
    const pending = new Map();
    const transcription = {
        model: { view: () => ({ state: 'ready' }), async verify() {}, cancel() {} },
        openAudio: async run => ({
            read: async () => run.frames.shift(),
            drain: async () => run.frames.splice(0),
            close: async () => {}
        }),
        recognizer: {
            async push(id, frame) {
                const text = '话术' + frame.samples[0];
                const result = { text, startMs: frame.atMs, endMs: frame.atMs + 300, final: !!frame.done };
                if (result.final) pending.delete(id);
                else pending.set(id, { ...result, text: text + ' 收尾', final: true });
                return [result];
            },
            async finish(id) {
                const result = pending.get(id);
                pending.delete(id);
                return result ? [result] : [];
            },
            close() { pending.clear(); }
        },
        ...changes
    };
    const server = new CollectorServer({ port: 0, settingsDir: directory, dataDir: directory,
        browserCollection: { transcription } });
    const monitor = server.liveMonitor;
    const { port } = await new Promise((resolve, reject) => server.start((err, data) => err ? reject(err) : resolve(data)));
    let stopped = false;
    async function shutdown() {
        if (stopped) return;
        stopped = true;
        await new Promise(resolve => server.stop(resolve));
    }
    t.after(async () => {
        await shutdown();
        if (!previousDir) fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    const local = 'http://127.0.0.1:' + port;
    const url = local + '/api/control/live-transcription';
    const post = async (body, expected = 200, origin = local) => {
        const response = await fetch(url, {
            method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body)
        });
        const text = await response.text();
        assert.equal(response.status, expected, text.slice(0, 150));
        assert.equal(response.headers.get('access-control-allow-origin'), null);
        return JSON.parse(text);
    };
    const runs = targets.map(({ browser, roomId }) => {
        const controller = new AbortController();
        const run = { id: browser, shop: monitor.config.shops[browser], roomId, state: 'ready',
            target: '', products: true, controller, signal: controller.signal, captures: [], frames: [], launch: Promise.resolve() };
        monitor.runs.set(browser, run);
        return run;
    });
    const sessions = () => server.transcription.view().sessions;
    const send = (index, number, done) => runs[index].frames.push({
        atMs: 1700000000000 + number * 1000, sampleRate: 16000, samples: Int16Array.of(number), done
    });
    return { directory, server, local, post, sessions, send, runs, shutdown };
}

test('只允许同源总控操作绑定的在播场次，拒绝跨域、过期房间、无效批次及任意路径', async t => {
    const { post, sessions, runs } = await fixture(t);
    const start = { action: 'start', targets };
    await post(start, 403, 'https://outside.invalid');
    await post({ action: 'history' }, 403, 'https://outside.invalid');
    for (const invalid of [
        { ...start, url: 'http://outside.invalid' }, { action: 'start' }, { action: 'start', targets: [] },
        { action: 'start', targets: [targets[0], targets[0]] },
        { action: 'start', targets: [targets[0], { browser: 'edge', roomId: '777' }] },
        { action: 'start', targets: [{ browser: 'chrome', roomId: 101 }] },
        { action: 'read', id: '../settings' }, { action: 'install', url: 'https://outside.invalid' },
        { action: 'stop' }, { action: 'stop', ids: [] }, { action: 'stop', ids: ['chrome'] }
    ]) await post(invalid, 400);
    runs[2].state = 'loading';
    await post(start, 400);
    assert.deepEqual(sessions(), {});
});

test('同场重复开始不重录，单店停止排空尾句，监控关闭和服务退出后分场复盘', async t => {
    const { post, sessions, send, server, directory, shutdown } = await fixture(t);
    const first = await post({ action: 'start', targets: [targets[0]] });
    const group = await post({ action: 'start', targets });
    assert.equal(first.sessions.chrome.id, group.sessions.chrome.id);
    assert.equal(new Set(Object.values(group.sessions).map(s => s.id)).size, 3);
    send(0, 47, false);
    send(1, 55, true);
    send(2, 64, false);
    await until(() => sessions().chrome.partial && sessions().edge.lines.length && sessions().firefox.partial);
    const history = () => post({ action: 'history' });
    assert.deepEqual((await history()).items.map(r => r.roomId), ['102']);
    const stop = { action: 'stop', ids: [group.sessions.chrome.id] };
    await Promise.all([post(stop), post(stop)]);
    assert.equal(sessions().chrome.active, false);
    assert.ok(sessions().edge.active && sessions().firefox.active);
    await server.liveMonitor.stop('firefox');
    await until(() => !sessions().firefox.active);
    send(1, 66, false);
    await until(() => sessions().edge.partial);
    await shutdown();
    const next = await fixture(t, {}, directory);
    assert.deepEqual(next.sessions(), {});
    const { items } = await next.post({ action: 'history' });
    assert.equal(items.length, 3);
    const read = roomId => next.post({ action: 'read', id: items.find(item => item.roomId === roomId).id });
    assert.deepEqual((await read('101')).lines, [{ startMs: 1700000047000, endMs: 1700000047300, text: '话术47 收尾' }]);
    assert.deepEqual((await read('102')).lines.map(line => line.text), ['话术55', '话术66 收尾']);
    assert.deepEqual((await read('103')).lines.map(line => line.text), ['话术64 收尾']);
    assert.equal((await read('101')).shop, 'chikoku官方旗舰店');
});

test('同场断流先定稿再恢复，过期停止指令不会关闭新会话，损坏尾行不丢前文', async t => {
    let broken = true;
    const { directory, post, sessions, send } = await fixture(t, {
        openAudio: async run => ({
            async read() {
                if (broken && run.frames.length === 1) {
                    broken = false;
                    throw new Error('secret-url');
                }
                return run.frames.shift();
            },
            async close() {}
        })
    });
    const start = () => post({ action: 'start', targets: [targets[0]] });
    const { sessions: first } = await start();
    send(0, 81, false);
    send(0, 82, true);
    await until(() => sessions().chrome.state === 'retrying');
    assert.doesNotMatch(JSON.stringify(sessions()), /secret-url/);
    await until(() => sessions().chrome.lines.length === 2);
    const stopOld = () => post({ action: 'stop', ids: [first.chrome.id] });
    await stopOld();
    const next = await start();
    assert.notEqual(first.chrome.id, next.sessions.chrome.id);
    await stopOld();
    assert.ok(sessions().chrome.active);
    fs.appendFileSync(path.join(directory, 'transcripts', first.chrome.id + '.jsonl'), '{"start');
    const old = await post({ action: 'read', id: first.chrome.id });
    assert.deepEqual(old.lines.map(r => r.text), ['话术81 收尾', '话术82']);
});

test('实时话术仅向本机总控推送，跨域事件流与房间快照不含转录数据', async t => {
    const { post, sessions, send, local } = await fixture(t);
    await post({ action: 'start', targets: [targets[1]] });
    send(1, 92, true);
    await until(() => sessions().edge.lines.length);
    async function subscribe(origin) {
        const res = await fetch(local + '/api/stream/subscribe', { headers: { origin } });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let data = '';
        while (data.split('\ndata: {').length < 2) {
            const chunk = await reader.read();
            data += decoder.decode(chunk.value, { stream: true });
        }
        await reader.cancel();
        return data;
    }
    assert.match(await subscribe(local), /话术92/);
    assert.doesNotMatch(await subscribe('https://outside.invalid'), /话术92|live:transcription/);
    assert.doesNotMatch(await (await fetch(local + '/api/rooms')).text(), /话术92/);
});

test('识别出草稿就推送，不必等下一次指标刷新', async t => {
    const { server, post, send, sessions } = await fixture(t);
    clearInterval(server.broadcastInterval);
    const events = [];
    server.sseClients.set({ write: text => events.push(text), end() {} }, true);
    await post({ action: 'start', targets: [targets[0]] });
    send(0, 86, false);
    await until(() => sessions().chrome.partial);
    assert.match(events.join(''), /event: live:transcription[\s\S]*话术86/);
    assert.doesNotMatch(events.join(''), /recentComments|metricHistory/);
});

test('主播换气时保持转录状态，持续静音后再提示暂无声音', async t => {
    const { post, send, sessions, runs } = await fixture(t);
    await post({ action: 'start', targets: [targets[0]] });
    send(0, 56, false);
    await until(() => sessions().chrome.partial);
    const silence = () => ({ sampleRate: 16000, samples: new Int16Array(4000), atMs: Date.now() });
    runs[0].frames.push(silence());
    await until(() => !runs[0].frames.length);
    assert.equal(sessions().chrome.state, 'listening');
    runs[0].frames.push(...Array.from({ length: 9 }, silence));
    await until(() => sessions().chrome.state === 'silent');
    runs[0].frames.length = 0;
    send(0, 71, true);
    await until(() => sessions().chrome.state === 'listening');
});

test('播放器启动卡住时可取消，取帧卡住时仍能保存已识别的尾句', { timeout: 8000 }, async t => {
    const hang = () => delay(4500, null, { ref: false }).then(() => { throw new Error(); });
    const { post, sessions, send, runs } = await fixture(t, {
        openAudio: async run => {
            run.opened = true;
            if (run.id === 'chrome') return hang();
            return {
                async read() {
                    if (run.frames.length) return run.frames.shift();
                    run.stalled = true;
                    return hang();
                },
                async close() { return hang(); }
            };
        }
    });
    const { sessions: initial } = await post({ action: 'start', targets: targets.slice(0, 2) });
    send(1, 73, false);
    await until(() => runs[0].opened && runs[1].stalled);
    await post({ action: 'stop', ids: Object.values(initial).map(item => item.id) });
    assert.equal(sessions().chrome.active, false);
    assert.equal(sessions().edge.active, false);
    assert.deepEqual(sessions().edge.lines.map(line => line.text), ['话术73 收尾']);
});

test('解码中点击停止，保存点击前缓冲的每批声音，停止后不再接收', async t => {
    const { server, send, sessions, post } = await fixture(t);
    const { recognizer } = server.transcription;
    const { push } = recognizer;
    const busy = Promise.withResolvers();
    let decoding = false;
    recognizer.push = async (id, frame) => {
        decoding = true;
        await busy.promise;
        return push(id, frame);
    };
    await post({ action: 'start', targets: [targets[0]] });
    send(0, 41, true);
    send(0, 42, true);
    send(0, 43, false);
    await until(() => decoding);
    const stop = server.transcription.stop();
    send(0, 44, true);
    busy.resolve();
    await stop;
    assert.deepEqual(sessions().chrome.lines.map(line => line.text), ['话术41', '话术42', '话术43 收尾']);
});

test('关闭店铺监控或服务时先排空已经收到的声音，再释放播放器', async t => {
    const { server, send, post, sessions, shutdown } = await fixture(t);
    await post({ action: 'start', targets });
    send(1, 51, false);
    await until(() => sessions().edge.partial);
    send(1, 52, true);
    await server.liveMonitor.stop('edge');
    await until(() => !sessions().edge.active);
    assert.equal(sessions().edge.lines.at(-1)?.text, '话术52');
    send(2, 63, true);
    await shutdown();
    assert.equal(sessions().firefox.lines.at(-1)?.text, '话术63');
});

test('写盘期间收到其他店铺的推送仍保留当前草稿，定稿后只显示一份', async t => {
    const { server, send, post, sessions } = await fixture(t);
    const store = server.transcription.store;
    const append = store.append.bind(store);
    const saving = Promise.withResolvers();
    let writing = false;
    store.append = async (...args) => {
        writing = true;
        await saving.promise;
        return append(...args);
    };
    await post({ action: 'start', targets });
    send(0, 58, false);
    await until(() => sessions().chrome.partial);
    send(0, 58, true);
    await until(() => writing);
    try {
        send(2, 66, false);
        await until(() => sessions().firefox.partial);
        assert.equal(sessions().chrome.partial?.text, '话术58');
    } finally {
        saving.resolve();
    }
    await until(() => sessions().chrome.lines.length);
    assert.equal(sessions().chrome.partial, null);
    assert.deepEqual(sessions().chrome.lines.map(line => line.text), ['话术58']);
});
