const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ScriptCommands, discoveryPath, handleCommandRequest } = require('../src/collector/commands');
const { LiveMonitor } = require('../src/collector/live-monitor');

function setup(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'live-launch-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    let time = Date.now();
    const now = () => time;
    const opened = [];
    const open = async (browser, room, token) => {
        opened.push({ browser, room, token });
        if (browser === 'edge') throw new Error('未找到 Edge');
    };
    const monitor = new LiveMonitor(directory, open, now);
    const commands = new ScriptCommands(now, monitor);
    return { monitor, commands, opened, directory, open, advance(ms) { time += ms; } };
}

test('starts all three once, isolates a missing browser and only retries that browser', async t => {
    const { monitor, opened } = setup(t);
    await Promise.all([monitor.start(), monitor.start()]);
    assert.deepEqual(opened.map(item => item.browser), ['chrome', 'edge', 'firefox']);
    assert.equal(new Set(opened.map(item => item.token)).size, 3);
    assert.equal(monitor.view().sessions.edge.state, 'error');
    assert.ok(!JSON.stringify(monitor.view()).includes(opened[0].token));
    await monitor.start('edge');
    assert.deepEqual(opened.slice(3).map(item => item.browser), ['edge']);
});

test('persists only normalized room IDs and does not automatically start without opt-in', async t => {
    const { monitor, opened, directory, open } = setup(t);
    const room = '7345678901234567890';
    const url = 'https://compass.jinritemai.com/screen/live/shop?from=list&live_room_id=' + room + '#fragment';
    const config = { autoStart: false, products: false, rooms: { chrome: url, edge: '', firefox: '12' } };
    monitor.save(config);
    await new LiveMonitor(directory, open).restore();
    assert.equal(opened.length, 0);
    monitor.save({ ...config, autoStart: true });
    await new LiveMonitor(directory, open).restore();
    assert.deepEqual(opened.map(item => item.room), [room, '', '12']);
    for (const invalid of ['0', room, url, url.replace('compass.', 'other.'), url.replace('from', 'live_room_id')]) {
        assert.throws(() => monitor.save({ ...config, rooms: { ...config.rooms, firefox: invalid } }));
    }
});

test('旧配置沿用当前店铺，保存的指定店铺在重启后仍通过直播概览查找', async t => {
    const { monitor, directory, opened, open } = setup(t);
    const empty = { chrome: '', edge: '', firefox: '' };
    const legacy = { autoStart: false, products: true, rooms: { ...empty, edge: '12' } };
    fs.writeFileSync(path.join(directory, 'live-monitor.json'), JSON.stringify(legacy));
    await monitor.restore();
    assert.deepEqual(monitor.view().config, { ...legacy, shops: empty });
    const shops = { chrome: 'chikoku官方旗舰店', edge: '', firefox: 'chikoku鞋类旗舰店' };
    assert.deepEqual(monitor.view().availableShops.toSorted(), [shops.chrome, shops.firefox, 'chikoku女鞋旗舰店'].toSorted());
    monitor.save({ ...legacy, shops, autoStart: true });
    assert.equal(opened.length, 0);
    const restored = new LiveMonitor(directory, open);
    await restored.restore();
    assert.deepEqual(restored.view().config.shops, shops);
    assert.deepEqual(opened.map(({ room }) => room), ['', '12', '']);
});

test('重复店铺、未知店铺、错误字段和同一浏览器的两类目标不能覆盖有效设置', t => {
    const { monitor } = setup(t);
    const config = monitor.view().config;
    const shops = { chrome: 'chikoku女鞋旗舰店', edge: '', firefox: '' };
    for (const invalid of [null, [], 'chrome', { chrome: '' }, { ...shops, opera: '' }, { ...shops, edge: 0 },
        { ...shops, edge: '未知店' }, { ...shops, firefox: shops.chrome }]) {
        assert.throws(() => monitor.save({ ...config, shops: invalid }), /店铺|设置/);
    }
    assert.throws(() => monitor.save({ ...config, shops, rooms: { ...config.rooms, chrome: '15' } }), /店铺.*房间|房间.*店铺/);
    assert.deepEqual(monitor.view().config, config);
});

test('更换指定店铺后旧概览不能绑定直播间，再次启动只重开目标变更的浏览器', async t => {
    const { monitor, opened } = setup(t);
    const shop = 'chikoku鞋类旗舰店';
    await monitor.start('firefox');
    await monitor.start('chrome');
    const old = opened[0];
    monitor.save({ ...monitor.view().config, shops: { chrome: '', edge: '', firefox: shop } });
    assert.equal(monitor.view().sessions.firefox.changed, true);
    assert.equal(monitor.discover({ token: old.token, roomId: '12', error: '' }), false);
    await monitor.start('firefox');
    await monitor.start('chrome');
    assert.equal(opened.length, 3);
    assert.equal(opened[2].browser, 'firefox');
    assert.equal(monitor.view().sessions.firefox.changed, false);
    assert.notEqual(opened[2].token, old.token);
    assert.equal(monitor.discover({ token: old.token, roomId: '12', error: '', shop }), false);
    assert.equal(monitor.discover({ token: opened[2].token, roomId: '13', error: '', shop }), true);
});

test('指定店铺只接受同名店铺的等待和开播报告，旧脚本收到升级提示', async t => {
    const { monitor, opened } = setup(t);
    const shop = 'chikoku女鞋旗舰店';
    monitor.save({ ...monitor.view().config, shops: { chrome: shop, edge: '', firefox: '' } });
    for (const report of [{ waiting: true }, { roomId: '12', error: '' }]) {
        for (const actual of [undefined, 'chikoku鞋类旗舰店']) {
            await monitor.start('chrome');
            assert.equal(monitor.discover({ token: opened.at(-1).token, ...report, shop: actual }), false);
            const session = monitor.view().sessions.chrome;
            assert.equal(session.state, 'error');
            assert.equal(session.roomId, '');
            assert.match(session.message, actual ? /店铺/ : /v1\.26\.0/);
        }
    }
});

test('reserves discovered rooms once and waits for the matching ready page and metrics receipt', async t => {
    const { monitor, commands, opened } = setup(t);
    monitor.save({ ...monitor.view().config, products: false });
    await monitor.start();
    const { token } = opened[0];
    const roomId = '655';
    assert.equal(monitor.discover({ token, roomId: '', error: '' }), true);
    assert.equal(monitor.discover({ token, roomId, error: '' }), true);
    assert.equal(monitor.discover({ token: opened[2].token, roomId, error: '' }), false);
    const page = {
        kind: 'compass', label: '店铺', clientId: randomUUID(), clientKey: randomUUID(),
        actions: ['compass.metrics.start', 'compass.products.start']
    };
    const launch = { token, roomId, ready: true, protocol: 2, role: 'metrics' };
    assert.equal(commands.poll(page).command, null);
    assert.equal(commands.poll({ ...page, launch: { ...launch, token: randomUUID() } }).command, null);
    assert.equal(commands.poll({ ...page, launch: { ...launch, roomId: '72' } }).command, null);
    assert.equal(commands.poll({ ...page, launch: { ...launch, ready: false } }).command, null);
    const first = commands.poll({ ...page, launch }).command;
    assert.equal(first.action, 'compass.metrics.start');
    assert.deepEqual(commands.poll({ ...page, launch }).command, first);
    const receipt = id => ({ id, status: 'succeeded', message: '' });
    assert.equal(commands.poll({ ...page, launch, receipt: receipt(first.id) }).command, null);
    assert.equal(monitor.view().sessions.chrome.state, 'ready');
    const refreshed = { ...page, clientId: randomUUID(), clientKey: randomUUID() };
    assert.equal(commands.poll({ ...refreshed, launch }).command, null);
    const resumed = commands.poll({ ...refreshed, launch: { ...launch, previousClientId: page.clientId } });
    assert.equal(resumed.command.action, 'compass.metrics.start');
    assert.notEqual(resumed.command.id, first.id);
    assert.equal(commands.poll({ ...page, launch }).command, null);
});

test('a manual room cannot duplicate a live room already found in another browser', async t => {
    const { monitor, opened } = setup(t);
    await monitor.start('chrome');
    assert.equal(monitor.discover({ token: opened[0].token, roomId: '83', error: '' }), true);
    monitor.save({ rooms: { chrome: '', edge: '', firefox: '83' }, autoStart: false, products: true });
    await monitor.start('firefox');
    assert.equal(opened.length, 1);
    assert.equal(monitor.view().sessions.firefox.state, 'error');
});

test('retry on a connected page respects the latest product setting without opening another window', async t => {
    const { monitor, metrics, products, poll, opened } = await splitPages(t);
    poll(metrics, poll(metrics).command);
    assert.equal(poll(products, poll(products).command, 'failed').streamAccepted, true);
    assert.equal(poll(products).streamAccepted, true);
    assert.equal(monitor.view().sessions.chrome.state, 'error');
    monitor.save({ ...monitor.view().config, products: false });
    await monitor.start('chrome');
    assert.equal(poll(metrics).streamAccepted, true);
    assert.equal(poll(products).streamAccepted, false);
    assert.equal(monitor.view().sessions.chrome.state, 'ready');
    assert.equal(opened.length, 1);
});

test('a late discovery cannot take over a retried launch', async t => {
    const { monitor, opened, advance } = setup(t);
    await monitor.start('firefox');
    advance(180000);
    assert.equal(monitor.view().sessions.firefox.state, 'error');
    await monitor.start('firefox');
    assert.equal(monitor.discover({ token: opened[0].token, roomId: '83', error: '' }), false);
    assert.equal(monitor.discover({ token: opened[1].token, roomId: '85', error: '' }), true);
});

async function discoveryClient(t, commands) {
    const server = http.createServer((req, res) => handleCommandRequest(req, res, discoveryPath, commands));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    return body => fetch('http://127.0.0.1:' + server.address().port + discoveryPath, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-W-Assistant-Client': '1' },
        body: JSON.stringify(body)
    });
}

test('仅向本次启动的概览返回对应店铺并接受核对后的开播报告', async t => {
    const { monitor, commands, opened } = setup(t);
    const post = await discoveryClient(t, commands);
    const shop = 'chikoku鞋类旗舰店';
    monitor.save({ ...monitor.view().config, shops: { chrome: '', edge: '', firefox: shop } });
    await monitor.start();
    const token = opened[2].token;
    const initial = { token, roomId: '', error: '' };
    const send = async body => (await post(body)).json();
    assert.deepEqual(await send({ ...initial, token: randomUUID() }), { accepted: false });
    assert.deepEqual(await send({ ...initial, token: opened[0].token }), { accepted: true });
    assert.deepEqual(await send(initial), { accepted: true, shop });
    assert.equal((await post({ token, waiting: true, shop: [] })).status, 400);
    assert.deepEqual(await send({ token, waiting: true, shop }), { accepted: true });
    assert.deepEqual(await send(initial), { accepted: true, shop });
    assert.deepEqual(await send({ token, roomId: '15', error: '', shop }), { accepted: true });
    assert.equal(monitor.view().sessions.firefox.roomId, '15');
    assert.deepEqual(await send(initial), { accepted: false });
});

test('an offline shop can keep waiting for the next broadcast until discovery stops or binds a room', async t => {
    const { monitor, commands, opened, advance } = setup(t);
    const post = await discoveryClient(t, commands);
    await monitor.start('chrome');
    const { token } = opened[0];
    assert.equal((await post({ token, waiting: 'true' })).status, 400);
    for (let i = 0; i < 4; i++) {
        advance(60000);
        assert.deepEqual(await (await post({ token, waiting: true })).json(), { accepted: true });
        assert.match(monitor.view().sessions.chrome.message, /等待开播/);
    }
    await monitor.start('chrome');
    assert.equal(opened.length, 1);
    assert.equal(monitor.discover({ token, roomId: '519', error: '' }), true);
    assert.equal(monitor.view().sessions.chrome.message, '');
    assert.equal(monitor.discover({ token, waiting: true }), false);
    await monitor.start('firefox');
    const offline = { token: opened[1].token, waiting: true };
    assert.equal(monitor.discover(offline), true);
    advance(91000);
    assert.equal(monitor.discover(offline), false);
});

async function splitPages(t, products = true) {
    const fixture = setup(t);
    const { monitor, opened, commands } = fixture;
    monitor.save({ rooms: { chrome: '815', edge: '', firefox: '' }, autoStart: false, products });
    await monitor.start('chrome');
    const page = role => ({
        clientId: randomUUID(), clientKey: randomUUID(), kind: 'compass', label: '罗盘',
        actions: ['compass.' + role + '.start'], launch: { token: opened[0].token, roomId: '815', ready: true, role, protocol: 2 }
    });
    const poll = (tab, command, status = 'succeeded') => commands.poll({
        ...tab, receipt: command && { id: command.id, status, message: '' }
    });
    return { ...fixture, metrics: page('metrics'), products: page('products'), poll, session: () => monitor.view().sessions.chrome };
}

function stream({ clientId, clientKey }) {
    return { clientId, clientKey };
}

test('only current page credentials can send a heartbeat or data for their room and role', async t => {
    const { metrics, products, poll, commands } = await splitPages(t);
    const accepts = (page, event) => commands.acceptsStream(stream(page), '815', event);
    assert.equal(accepts(metrics), false);
    assert.equal(poll(metrics).streamAccepted, true);
    assert.equal(poll(products).streamAccepted, true);
    for (const page of [metrics, products]) {
        assert.equal(accepts(page), true);
        assert.equal(accepts(page, 'PRODUCT_LIST'), page === products);
        assert.equal(accepts(page, 'ROOM_METRICS'), page === metrics);
        assert.equal(accepts(page, ''), false);
        assert.equal(accepts({ ...page, clientKey: randomUUID() }), false);
        assert.equal(commands.acceptsStream(stream(page), '816'), false);
        assert.equal(commands.acceptsStream({ ...stream(page), role: 'metrics' }, '815'), false);
    }
});

test('refresh revokes the old client immediately, including commands and attempts to reclaim its role', async t => {
    const { metrics, products, poll, commands, monitor } = await splitPages(t);
    poll(metrics, poll(metrics).command);
    poll(products);
    const replacement = { ...metrics, clientId: randomUUID(), clientKey: randomUUID(),
        launch: { ...metrics.launch, previousClientId: metrics.clientId } };
    const action = { clientId: metrics.clientId, action: metrics.actions[0] };
    commands.submit(action);
    assert.equal(poll(replacement).streamAccepted, true);
    assert.equal(commands.acceptsStream(stream(metrics), '815'), false);
    assert.equal(commands.acceptsStream(stream(replacement), '815'), true);
    assert.deepEqual(poll(metrics), { command: null, streamAccepted: false });
    assert.equal(poll({ ...metrics, launch: { ...metrics.launch, previousClientId: replacement.clientId } }).streamAccepted, false);
    assert.throws(() => commands.submit(action), { status: 409 });
    assert.deepEqual(commands.snapshot().clients.map(page => page.id), [products.clientId, replacement.clientId]);
    monitor.save({ ...monitor.view().config, rooms: { chrome: '816', edge: '', firefox: '' } });
    assert.equal(commands.acceptsStream(stream(replacement), '815'), false);
    assert.equal(poll(products).streamAccepted, false);
    assert.deepEqual(commands.snapshot().clients, []);
});

test('a legacy launch cannot claim the new role and prompts for an upgrade', async t => {
    const { metrics, poll, commands, session } = await splitPages(t);
    delete metrics.launch.protocol;
    assert.deepEqual(poll(metrics), { command: null, streamAccepted: false });
    assert.equal(session().state, 'error');
    assert.match(session().message, /v1\.26\.0/);
    assert.deepEqual(commands.snapshot().clients, []);
});

test('the page key stays bound through the entire live connection and expires with its owner', async t => {
    const { metrics, commands, poll, advance } = await splitPages(t, false);
    poll(metrics, poll(metrics).command);
    advance(76000);
    assert.throws(() => poll({ ...metrics, clientKey: randomUUID() }), { status: 403 });
    assert.equal(commands.acceptsStream(stream(metrics), '815'), true);
    advance(15000);
    assert.equal(commands.acceptsStream(stream(metrics), '815'), false);
    assert.equal(poll(metrics).streamAccepted, false);
    assert.deepEqual(commands.snapshot().clients, []);
});

test('automatic sessions and restored shop assignments suppress legacy uploads and manual pages', async t => {
    const { monitor, commands, directory, open } = setup(t);
    const page = { clientId: randomUUID(), clientKey: randomUUID(), kind: 'compass', label: '大屏',
        actions: ['compass.metrics.start'] };
    assert.equal(commands.acceptsStream(undefined, '815'), true);
    commands.poll(page);
    await monitor.start('chrome');
    assert.equal(commands.acceptsStream(undefined, '815'), false);
    assert.equal(commands.poll(page).streamAccepted, false);
    assert.deepEqual(commands.snapshot().clients, []);
    monitor.save({ ...monitor.view().config, shops: { chrome: 'chikoku女鞋旗舰店', edge: '', firefox: '' } });
    const restored = new LiveMonitor(directory, open);
    await restored.restore();
    const afterRestart = new ScriptCommands(Date.now, restored);
    assert.equal(afterRestart.acceptsStream(undefined, '815'), false);
    assert.equal(afterRestart.poll(page).streamAccepted, false);
    assert.deepEqual(afterRestart.snapshot().clients, []);
    const qianchuan = { ...page, kind: 'qianchuan', actions: ['qianchuan.live.start'] };
    assert.deepEqual(afterRestart.poll(qianchuan), { command: null });
    assert.equal(afterRestart.snapshot().clients[0].kind, 'qianchuan');
});

test('only the bound metrics page can launch the product page and both receipts are required', async t => {
    const { metrics, products, poll, session, commands } = await splitPages(t);
    assert.equal(poll(products).command, null);
    const first = poll(metrics);
    assert.equal(first.openProducts, true);
    assert.equal(first.command.action, 'compass.metrics.start');
    assert.deepEqual(poll(metrics), first);
    assert.deepEqual(poll({ ...metrics, clientId: randomUUID() }), { command: null, streamAccepted: false });
    assert.equal(poll({ ...products, clientId: randomUUID(), launch: { ...products.launch, roomId: '999' } }).command, null);
    const second = poll(products);
    assert.equal(second.command.action, 'compass.products.start');
    assert.equal(second.openProducts, undefined);
    assert.equal(poll(metrics).openProducts, undefined);
    assert.equal(poll(products, first.command).receiptAccepted, false);
    assert.equal(poll(products, second.command).receiptAccepted, true);
    assert.equal(session().state, 'metrics');
    assert.equal(poll(metrics, first.command).command, null);
    assert.equal(session().state, 'ready');
    assert.equal(commands.snapshot().commands.length, 2);
});

test('a monitor with products disabled does not request or accept a products tab', async t => {
    const { metrics, products, poll, session } = await splitPages(t, false);
    const first = poll(metrics);
    assert.equal(first.openProducts, undefined);
    assert.equal(poll(products).command, null);
    poll(metrics, first.command);
    assert.equal(session().state, 'ready');
});

test('refreshing a product tab reconfigures only that role and retry preserves the connected metrics tab', async t => {
    const { metrics, products, poll, session, opened, monitor, advance } = await splitPages(t);
    poll(metrics, poll(metrics).command);
    assert.notEqual(session().state, 'ready');
    poll(products, poll(products).command);
    const refreshed = {
        ...products, clientId: randomUUID(), clientKey: randomUUID(),
        launch: { ...products.launch, previousClientId: products.clientId }
    };
    const command = poll(refreshed).command;
    assert.equal(command.action, 'compass.products.start');
    assert.equal(poll(products).command, null);
    assert.deepEqual(poll(metrics), { command: null, streamAccepted: true });
    poll(refreshed, command, 'failed');
    assert.equal(session().state, 'error');
    assert.match(session().message, /商品/);
    await monitor.start('chrome');
    assert.deepEqual(poll(metrics), { command: null, streamAccepted: true });
    poll(refreshed, poll(refreshed).command);
    assert.equal(session().state, 'ready');
    advance(60000);
    poll(metrics);
    advance(31000);
    assert.equal(session().state, 'error');
    assert.match(session().message, /商品/);
    await monitor.start('chrome');
    assert.equal(opened.length, 1);
    const retry = poll(metrics);
    assert.equal(retry.command, null);
    assert.equal(retry.openProducts, true);
    assert.equal(poll({ ...products, clientId: randomUUID() }).command.action, 'compass.products.start');
});

test('a retry after a missing product page grants a fresh open request even if the error poll was missed', async t => {
    const { metrics, poll, session, advance, monitor } = await splitPages(t);
    const first = poll(metrics);
    assert.ok(first.openProductsId);
    advance(60000);
    assert.equal(poll(metrics, first.command).openProductsId, first.openProductsId);
    advance(31000);
    assert.equal(session().state, 'error');
    await monitor.start('chrome');
    const retry = poll(metrics);
    assert.equal(retry.openProducts, true);
    assert.notEqual(retry.openProductsId, first.openProductsId);
});

test('a connected product tab cannot mask a lost metrics tab and survives a new metrics window', async t => {
    const { metrics, products, poll, session, monitor, advance, opened } = await splitPages(t);
    poll(metrics, poll(metrics).command);
    poll(products, poll(products).command);
    advance(60000);
    poll(products);
    advance(31000);
    assert.equal(session().state, 'error');
    assert.match(session().message, /直播/);
    await monitor.start('chrome');
    assert.deepEqual(opened[1], opened[0]);
    assert.equal(poll(metrics).streamAccepted, false);
    const lateRefresh = { ...metrics, clientId: randomUUID(), clientKey: randomUUID(),
        launch: { ...metrics.launch, previousClientId: metrics.clientId } };
    assert.equal(poll(lateRefresh).streamAccepted, false);
    assert.equal(poll(products).command, null);
    const replacement = { ...metrics, clientId: randomUUID() };
    const next = poll(replacement);
    assert.equal(next.openProducts, undefined);
    poll(replacement, next.command);
    assert.equal(session().state, 'ready');
});
