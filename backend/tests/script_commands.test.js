const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const test = require('node:test');
const { ScriptCommands, controlPath, pollPath } = require('../src/collector/commands');
const { CollectorServer } = require('../src/collector/server');

function compass() {
    return { clientId: randomUUID(), clientKey: randomUUID(), kind: 'compass', label: '罗盘 123',
        actions: ['compass.metrics.start', 'compass.products.start'] };
}

function qianchuan() {
    return { clientId: randomUUID(), clientKey: randomUUID(), kind: 'qianchuan', label: '千川旗舰店',
        actions: ['qianchuan.products.start', 'qianchuan.live.start', 'qianchuan.job.resume', 'qianchuan.job.stop'] };
}

test('manual collection accepts anonymous data but never accepts forged or unassigned stream identities', () => {
    const commands = new ScriptCommands();
    const page = compass();
    commands.poll(page);
    assert.equal(commands.acceptsStream(undefined, '654'), true);
    for (const stream of [null, {}, [], { clientId: page.clientId, clientKey: page.clientKey }]) {
        assert.equal(commands.acceptsStream(stream, '654'), false);
    }
    const launch = { token: randomUUID(), roomId: '654', ready: true, role: 'metrics', protocol: 2 };
    assert.equal(commands.poll({ ...compass(), launch }).streamAccepted, false);
    assert.throws(() => commands.poll({ ...compass(), launch: { ...launch, protocol: '2' } }), { status: 400 });
    assert.deepEqual(commands.snapshot().clients.map(item => item.id), [page.clientId]);
});

test('split launch restricts dashboard commands to the declared page role', () => {
    const commands = new ScriptCommands();
    const page = compass();
    const launch = { token: randomUUID(), roomId: '654', ready: true, role: 'metrics' };
    assert.throws(() => commands.poll({ ...page, launch: { ...launch, role: 'unknown' } }), { status: 400 });
    commands.poll({ ...page, launch });
    assert.deepEqual(commands.snapshot().clients[0].actions, ['compass.metrics.start']);
    assert.throws(() => commands.submit({ clientId: page.clientId, action: 'compass.products.start' }), { status: 400 });
    commands.submit({ clientId: page.clientId, action: 'compass.metrics.start' });
    for (const change of [{ role: 'products' }, { roomId: '655' }, { token: randomUUID() }]) {
        assert.throws(() => commands.poll({ ...page, launch: { ...launch, ...change } }), { status: 403 });
    }
    assert.equal(commands.poll({ ...page, launch }).command.action, 'compass.metrics.start');
});

test('delivers only to the selected page, repeats the command id until a receipt, and keeps terminal receipts idempotent', () => {
    const commands = new ScriptCommands();
    const page = qianchuan();
    const other = qianchuan();
    commands.poll(page);
    commands.poll(other);
    const { command } = commands.submit({ clientId: page.clientId, action: 'qianchuan.live.start' });
    assert.equal(command.status, 'queued');
    assert.equal(command.clientLabel, page.label);
    assert.equal(commands.poll(other).command, null);
    assert.throws(() => commands.submit({ clientId: page.clientId, action: 'qianchuan.products.start' }), { status: 409 });
    const receipt = { id: command.id, status: 'succeeded', message: '直播业绩采集已启动' };
    assert.equal(commands.poll({ ...page, receipt }).receiptAccepted, false);
    const delivered = { id: command.id, action: 'qianchuan.live.start' };
    assert.deepEqual(commands.poll(page).command, delivered);
    assert.equal(commands.snapshot().commands[0].status, 'dispatched');
    assert.deepEqual(commands.poll({ ...page, actions: [] }).command, delivered);
    assert.throws(() => commands.poll({ ...page, clientKey: randomUUID() }), { status: 403 });
    assert.equal(commands.poll({ ...other, receipt }).receiptAccepted, false);
    assert.deepEqual(commands.poll({ ...page, receipt }), { receiptAccepted: true, command: null });
    assert.deepEqual(commands.poll({ ...page, receipt }), { receiptAccepted: true, command: null });
    assert.equal(commands.poll({ ...page, receipt: { ...receipt, status: 'failed' } }).receiptAccepted, false);
    const { command: stop } = commands.submit({ clientId: page.clientId, action: 'qianchuan.job.stop' });
    assert.deepEqual(commands.poll({ ...page, receipt }).command, { id: stop.id, action: stop.action });
    assert.deepEqual(commands.snapshot().commands.map(({ id, status }) => [id, status]), [[stop.id, 'dispatched'], [command.id, 'succeeded']]);
    assert.equal(commands.snapshot().commands[1].message, receipt.message);
    assert.equal(JSON.stringify(commands.snapshot()).includes(page.clientKey), false);
});

test('expires unclaimed instructions separately from unconfirmed execution, allowing a verified late receipt', () => {
    let now = 0;
    const commands = new ScriptCommands(() => now);
    const first = compass(), second = compass();
    commands.poll(first);
    commands.poll(second);
    const queued = commands.submit({ clientId: first.clientId, action: first.actions[0] }).command;
    const dispatched = commands.submit({ clientId: second.clientId, action: second.actions[1] }).command;
    commands.poll(second);
    now += 121_000;
    const snapshot = commands.snapshot();
    assert.deepEqual(snapshot.clients, []);
    assert.deepEqual(snapshot.commands.map(entry => entry.status), ['unknown', 'expired']);
    assert.throws(() => commands.submit({ clientId: first.clientId, action: first.actions[0] }), { status: 409 });
    assert.equal(commands.poll(first).command, null);
    assert.equal(commands.poll(second).command, null);
    assert.equal(commands.poll({ ...first, receipt: { id: queued.id, status: 'failed', message: '' } }).receiptAccepted, false);
    assert.equal(commands.poll({ ...second, receipt: { id: dispatched.id, status: 'succeeded', message: '已执行' } }).receiptAccepted, true);
    assert.equal(commands.snapshot().commands[0].status, 'succeeded');
});

test('revalidates available actions and retains a bounded recent command history', () => {
    const commands = new ScriptCommands();
    const page = compass();
    assert.throws(() => commands.poll({ ...page, actions: ['qianchuan.live.start'] }), { status: 400 });
    commands.poll(page);
    assert.throws(() => commands.submit({ clientId: page.clientId, action: 'qianchuan.live.start' }), { status: 400 });
    commands.submit({ clientId: page.clientId, action: page.actions[0] });
    assert.equal(commands.poll({ ...page, actions: [] }).command, null);
    assert.equal(commands.snapshot().commands[0].status, 'failed');
    for (let i = 0; i < 105; i++) {
        commands.poll(page);
        commands.submit({ clientId: page.clientId, action: page.actions[0] });
        commands.poll({ ...page, actions: [] });
    }
    assert.equal(commands.snapshot().commands.length, 100);
});

test('accepts only local dashboard writes and privileged userscript polls without advertising cross-origin access', async t => {
    const server = new CollectorServer({ port: 0, store: {} });
    const { port } = await new Promise((resolve, reject) => server.start((err, address) => err ? reject(err) : resolve(address)));
    t.after(() => new Promise(resolve => server.stop(resolve)));
    const origin = 'http://127.0.0.1:' + port;
    const page = compass();
    const payload = { clientId: page.clientId, action: page.actions[0] };
    const post = (route, value, headers = {}) => fetch(origin + route, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value)
    });
    const gm = { 'X-W-Assistant-Client': '1' };
    for (const allowedOrigin of [undefined, 'https://compass.jinritemai.com', 'chrome-extension://' + 'g'.repeat(32), 'moz-extension://' + randomUUID()]) {
        const headers = allowedOrigin ? { ...gm, Origin: allowedOrigin } : gm;
        assert.equal((await post(pollPath, page, headers)).status, 200);
    }
    for (const response of await Promise.all([
        post(pollPath, page), post(pollPath, page, { ...gm, Origin: 'https://unrelated.example' }),
        post(pollPath, page, { ...gm, Origin: 'https://qianchuan.jinritemai.com' }),
        post(controlPath, payload), post(controlPath, payload, { Origin: 'null' }),
        post(controlPath, payload, { Origin: origin, 'Sec-Fetch-Site': 'cross-site' }),
        post(controlPath, payload, { Origin: origin, 'X-Forwarded-Host': 'example.test' }),
        fetch(origin + pollPath, { method: 'OPTIONS', headers: { Origin: 'https://compass.jinritemai.com' } }),
        fetch(origin + controlPath, { headers: { Origin: 'https://unrelated.example' } })
    ])) {
        assert.equal(response.status, 403);
        assert.equal(response.headers.get('access-control-allow-origin'), null);
        assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    for (const [target, host] of [[controlPath, 'example.test'], ['http://example.test' + controlPath, new URL(origin).host]]) {
        const status = await new Promise((resolve, reject) => {
            http.get(origin, { path: target, headers: { Host: host } }, res => {
                res.resume();
                resolve(res.statusCode);
            }).on('error', reject);
        });
        assert.equal(status, 403);
    }
    assert.equal((await post(controlPath, payload, { Origin: origin, 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await post(controlPath, { ...payload, args: 'extra' }, { Origin: origin })).status, 400);
    assert.equal((await post(controlPath, { ...payload, action: 'x'.repeat(4500) }, { Origin: origin })).status, 413);
    const sent = await post(controlPath, payload, { Origin: origin });
    assert.equal(sent.status, 202);
    const { command } = await sent.json();
    const delivered = await (await post(pollPath, page, gm)).json();
    assert.deepEqual(delivered.command, { id: command.id, action: payload.action });
    const response = await post(pollPath, { ...page, receipt: { id: command.id, status: 'failed', message: '未找到指标面板' } }, gm);
    assert.equal((await response.json()).receiptAccepted, true);
    const snapshot = await (await fetch(origin + controlPath)).json();
    assert.equal(snapshot.commands[0].status, 'failed');
    assert.equal(snapshot.clients[0].id, page.clientId);
});
