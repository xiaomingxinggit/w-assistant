const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ScriptCommands } = require('../src/collector/commands');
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

test('reserves discovered rooms once and waits for the matching ready page and metrics receipt', async t => {
    const { monitor, commands, opened } = setup(t);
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
    const launch = { token, roomId, ready: true };
    assert.equal(commands.poll(page).command, null);
    assert.equal(commands.poll({ ...page, launch: { ...launch, token: randomUUID() } }).command, null);
    assert.equal(commands.poll({ ...page, launch: { ...launch, roomId: '72' } }).command, null);
    assert.equal(commands.poll({ ...page, launch: { ...launch, ready: false } }).command, null);
    const first = commands.poll({ ...page, launch }).command;
    assert.equal(first.action, 'compass.metrics.start');
    assert.deepEqual(commands.poll({ ...page, launch }).command, first);
    const receipt = id => ({ id, status: 'succeeded', message: '' });
    const second = commands.poll({ ...page, launch, receipt: receipt(first.id) }).command;
    assert.equal(second.action, 'compass.products.start');
    assert.equal(commands.poll({ ...page, launch, receipt: receipt(second.id) }).command, null);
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
    const { monitor, commands, opened } = setup(t);
    const config = { rooms: { chrome: '91', edge: '', firefox: '' }, autoStart: false, products: true };
    monitor.save(config);
    await monitor.start('chrome');
    const page = {
        kind: 'compass', label: '店铺', clientId: randomUUID(), clientKey: randomUUID(),
        actions: ['compass.metrics.start', 'compass.products.start'],
        launch: { token: opened[0].token, roomId: '91', ready: true }
    };
    const receipt = (id, status) => commands.poll({ ...page, receipt: { id, status, message: '' } });
    const first = commands.poll(page).command;
    const products = receipt(first.id, 'succeeded').command;
    receipt(products.id, 'failed');
    assert.equal(monitor.view().sessions.chrome.state, 'error');
    monitor.save({ ...config, products: false });
    await monitor.start('chrome');
    const retry = commands.poll(page).command;
    assert.equal(retry.action, 'compass.metrics.start');
    assert.equal(receipt(retry.id, 'succeeded').command, null);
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
