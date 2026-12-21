const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const { once } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { CollectorServer } = require('../src/collector/server');

async function fixture(t) {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-desktop-busy-'));
    const server = new CollectorServer({ port: 0, dataDir: folder, settingsDir: folder, browserCollection: {} });
    t.after(async () => {
        await new Promise(resolve => server.stop(resolve));
        await fs.rm(folder, { recursive: true, force: true });
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, value) => err ? reject(err) : resolve(value)));
    const origin = 'http://127.0.0.1:' + port;
    const post = (url, body, headers) => fetch(origin + url, {
        method: 'POST', headers: { origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
    });
    return { server, post, origin };
}

test('安装预留期间拒绝新任务，准备失败解除后可继续操作', async t => {
    const { server, post } = await fixture(t);
    const action = () => post('/api/control/live-monitor', { action: 'stop' });
    const release = server.reserveUpdate();
    assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' });
    assert.equal((await action()).status, 409);
    assert.equal((await post('/api/feishu/sync/start', {})).status, 409);
    assert.equal((await post('/api/control/live-transcription', { action: 'install' })).status, 409);
    release();
    const second = server.reserveUpdate();
    release();
    assert.equal((await action()).status, 409);
    second();
    assert.equal((await action()).status, 200);
});

test('采集、转录、模型下载、监控和排班同步均会阻止重启', async t => {
    const { server } = await fixture(t);
    const busy = () => assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' });
    const job = server.browser.run(new AbortController(), () => Promise.resolve());
    busy();
    await job;
    server.liveMonitor.runs.set('chrome', { state: 'ready', signal: new AbortController().signal });
    try { busy(); } finally { server.liveMonitor.runs.clear(); }
    server.transcription.entries.set('chrome', { task: Promise.resolve() });
    try { busy(); } finally { server.transcription.entries.clear(); }
    server.transcription.model.pending = Promise.resolve();
    busy();
    server.transcription.model.pending = null;
    server.feishuSync.operation = Promise.resolve();
    busy();
    server.feishuSync.operation = null;
    server.reserveUpdate()();
});

test('等待排班绑定信息时已有启动请求，检查到预留之间不能插队', async t => {
    const { server, post } = await fixture(t);
    const started = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    server.feishuSync.destination = async () => {
        started.resolve();
        return waiting.promise;
    };
    const request = post('/api/feishu/sync/start', {});
    await started.promise;
    try { assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' }); }
    finally { waiting.resolve(null); }
    assert.equal((await request).status, 400);
    server.reserveUpdate()();
});

test('分段提交刷新请求时阻止更新，响应完成或客户端中断后解除', async t => {
    const { server, origin } = await fixture(t);
    for (const abort of [false, true]) {
        const started = once(server.server, 'request');
        const request = http.request(origin + '/api/control/refresh', { method: 'POST' });
        const result = once(request, 'response');
        request.write('{');
        const [, response] = await started;
        try {
            assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' });
        } finally {
            if (abort) {
                const closed = once(response, 'close');
                request.destroy();
                await assert.rejects(result, { code: 'ECONNRESET' });
                await closed;
            } else {
                request.end('}');
                const [reply] = await result;
                reply.resume();
                assert.equal(reply.statusCode, 202);
            }
        }
        server.reserveUpdate()();
    }
});

test('客户端断开后仍须等待已开始的异步请求处理结束', async t => {
    const { server, origin } = await fixture(t);
    const started = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    server.feishuSync.destination = () => {
        started.resolve();
        return waiting.promise;
    };
    const accepted = once(server.server, 'request');
    const request = http.request(origin + '/api/feishu/sync/start', {
        method: 'POST', headers: { origin, 'Content-Type': 'application/json' }
    });
    const result = once(request, 'response');
    request.end('{}');
    const [, response] = await accepted;
    await started.promise;
    const closed = once(response, 'close');
    request.destroy();
    await assert.rejects(result, { code: 'ECONNRESET' });
    await closed;
    try { assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' }); }
    finally { waiting.resolve(null); }
    await new Promise(setImmediate);
    server.reserveUpdate()();
});

test('千川脚本尚未领取或回执的指令会阻止安装，过期后允许重试', async t => {
    const { server } = await fixture(t);
    const page = { clientId: randomUUID(), clientKey: randomUUID(), kind: 'qianchuan', label: '店铺',
        actions: ['qianchuan.products.start'] };
    const commands = server.scriptCommands;
    commands.poll(page);
    commands.submit({ clientId: page.clientId, action: page.actions[0] });
    assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' });
    commands.poll(page);
    assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' });
    commands.now = () => Date.now() + 130000;
    server.reserveUpdate()();
});

test('千川启动回执和后续轮询持续阻止更新，停止回执解除限制', async t => {
    const { server, post } = await fixture(t);
    const page = { clientId: randomUUID(), clientKey: randomUUID(), kind: 'qianchuan', label: '店铺',
        actions: ['qianchuan.products.start', 'qianchuan.job.stop'] };
    const poll = async (collecting, id) => {
        const receipt = id && { id, status: 'succeeded', message: '成功' };
        const response = await post('/api/sentinel/commands/poll', { ...page, receipt }, {
            origin: 'https://qianchuan.jinritemai.com', 'X-W-Assistant-Client': '1',
            ...(collecting && { 'X-W-Assistant-Collecting': '1' })
        });
        assert.equal(response.status, 200);
        return response.json();
    };
    await poll(false);
    const send = action => server.scriptCommands.submit({ clientId: page.clientId, action }).command;
    const start = send(page.actions[0]);
    assert.equal((await poll(false)).command.id, start.id);
    assert.equal((await poll(true, start.id)).receiptAccepted, true);
    assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' });
    await poll(true);
    assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' });
    const stop = send(page.actions[1]);
    assert.equal((await poll(true)).command.id, stop.id);
    assert.equal((await poll(false, stop.id)).receiptAccepted, true);
    server.reserveUpdate()();
});

test('仅在线千川页面的有效采集信号阻止更新，空闲或心跳过期后解除', async t => {
    const { server } = await fixture(t);
    const commands = server.scriptCommands;
    const page = { clientId: randomUUID(), clientKey: randomUUID(), kind: 'qianchuan', label: '店铺', actions: [] };
    let now = 0;
    commands.now = () => now;
    commands.poll({ ...page, clientId: randomUUID(), kind: 'compass' }, undefined, true);
    assert.throws(() => commands.poll({ ...page, clientKey: '' }, undefined, true), { status: 400 });
    server.reserveUpdate()();
    commands.poll(page, undefined, true);
    assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' });
    commands.poll(page);
    server.reserveUpdate()();
    commands.poll(page, undefined, true);
    now = 70000;
    commands.poll(page, undefined, true);
    now = 80000;
    assert.throws(() => server.reserveUpdate(), { code: 'UPDATE_BUSY' });
    now = 145000;
    server.reserveUpdate()();
});
