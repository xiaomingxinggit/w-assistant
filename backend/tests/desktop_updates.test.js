const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { registerDesktopUpdates } = require('../src/presentation/desktop-updates');
const { assetName, releasesPageUrl } = require('../src/presentation/github-release');

const origin = 'http://127.0.0.1:28888';
const bytes = Buffer.from('synthetic Windows release');
const sha256 = createHash('sha256').update(bytes).digest('hex');

function setup(t, { root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-updates-')), mode = 'portable', ...overrides } = {}) {
    const handlers = new Map();
    const events = new EventEmitter();
    const balloons = [];
    const requests = [];
    const mainFrame = { url: origin + '/' };
    const sender = { mainFrame, send: (...args) => events.emit(...args), isDestroyed: () => false };
    const event = { sender, senderFrame: mainFrame };
    const win = { webContents: sender, isDestroyed: () => false, isMinimized: () => false, focus() {}, show() {} };
    const tray = Object.assign(new EventEmitter(), {
        setToolTip() {}, displayBalloon(info) { balloons.push(info); }, destroy() { this.destroyed = true; }
    });
    const electron = {
        app: { isPackaged: Boolean(mode), getVersion: () => '1.7.0', getPath: () => root },
        ipcMain: {
            handle(name, fn) { assert.ok(!handlers.has(name)); handlers.set(name, fn); },
            removeHandler(name) { handlers.delete(name); }
        },
        Tray: class { constructor() { return tray; } },
        dialog: { showMessageBox() { throw new Error('不应弹出确认框'); } }
    };
    const name = assetName(mode || 'portable', '1.8.0');
    const asset = {
        name, state: 'uploaded', size: bytes.length, digest: 'sha256:' + sha256,
        browser_download_url: releasesPageUrl + '/download/v1.8.0/' + name
    };
    const updates = registerDesktopUpdates({
        electron, origin, mode, icon: 'app.ico', getWindow: () => win,
        async fetch(url) {
            requests.push(url);
            if (url === asset.browser_download_url) return new Response(bytes);
            return Response.json({ tag_name: 'v1.8.0', draft: false, prerelease: false, assets: [asset] });
        },
        ...overrides
    });
    const invoke = async (name, ...args) => handlers.get('updates:' + name)(event, ...args);
    t.after(() => {
        updates.stop();
        fs.rmSync(root, { recursive: true, force: true });
    });
    return { updates, root, electron, handlers, event, win, events, balloons, requests, tray, invoke };
}

test('自动检查只提示一次，托盘打开面板，关闭时释放定时器和全部 IPC', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const { events, requests, updates, balloons, tray, handlers, invoke } = setup(t);
    assert.equal((await invoke('state')).autoCheck, true);
    t.mock.timers.tick(4999);
    assert.equal(requests.length, 0);
    const available = () => new Promise(resolve => {
        function onChange(state) {
            if (state.phase === 'available') {
                events.off('updates:change', onChange);
                resolve(state);
            }
        }
        events.on('updates:change', onChange);
    });
    let result = available();
    t.mock.timers.tick(1);
    assert.equal((await result).version, '1.8.0');
    result = available();
    t.mock.timers.tick(3600000);
    assert.equal((await result).autoCheck, true);
    assert.equal(requests.length, 2);
    assert.equal(balloons.length, 1);
    const opened = once(events, 'updates:open');
    tray.emit('balloon-click');
    await opened;
    updates.stop();
    t.mock.timers.tick(3600000);
    assert.equal(requests.length, 2);
    assert.ok(tray.destroyed);
    assert.equal(handlers.size, 0);
});

test('关闭自动检查后重启仍保留偏好，帮助菜单仍可主动检测', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const first = setup(t);
    await assert.rejects(first.invoke('auto-check', 'false'));
    assert.equal((await first.invoke('auto-check', false)).autoCheck, false);
    first.updates.stop();
    const { invoke, updates, requests, events } = setup(t, { root: first.root });
    assert.equal((await invoke('state')).autoCheck, false);
    t.mock.timers.tick(3600000);
    assert.equal(requests.length, 0);
    const opened = once(events, 'updates:open');
    await updates.open();
    await opened;
    assert.equal((await invoke('state')).phase, 'available');
    assert.equal(requests.length, 1);
    assert.equal((await invoke('auto-check', true)).autoCheck, true);
    updates.stop();
    assert.equal((await setup(t, { root: first.root }).invoke('state')).autoCheck, true);
});

test('所有更新操作仅接受当前窗口总控主框架，开发运行不会下载或定时检查', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const { handlers, event, requests, invoke } = setup(t, { mode: null });
    assert.equal((await invoke('state')).current, require('../package.json').version);
    assert.equal(handlers.size, 5);
    for (const handle of handlers.values()) {
        for (const source of [{ ...event, sender: {} }, { ...event, senderFrame: { ...event.senderFrame } }]) {
            await assert.rejects(async () => handle(source), /无权/);
        }
        for (const url of ['https://example.com/', origin + '/api/test', 'http://127.0.0.1:28000/']) {
            event.senderFrame.url = url;
            await assert.rejects(async () => handle(event), /无权/);
        }
        event.senderFrame.url = origin + '/index.html#dashboard';
    }
    t.mock.timers.tick(3600000);
    for (const action of ['state', 'check', 'download', 'install']) assert.equal((await invoke(action)).phase, 'idle');
    assert.equal(requests.length, 0);
});

test('安装版只在明确确认后交接，临时忙碌或启动失败保留下载并允许重试', async t => {
    const attempts = [];
    let busy = true;
    let fail = true;
    const { electron, invoke, win, updates } = setup(t, {
        mode: 'installer',
        reserve() {
            if (busy) throw Object.assign(new Error(), { code: 'UPDATE_BUSY' });
            attempts.push('reserve');
            return () => attempts.push('release');
        },
        async launch(mode, file, digest) {
            attempts.push([mode, path.basename(file), digest]);
            if (fail) throw new Error();
        },
        quit: () => attempts.push('quit')
    });
    assert.equal((await invoke('install')).phase, 'idle');
    await invoke('check');
    assert.equal((await invoke('download')).phase, 'ready');
    const confirm = Promise.withResolvers();
    electron.dialog.showMessageBox = (owner, options) => {
        assert.equal(owner, win);
        assert.equal(options.defaultId, options.cancelId);
        assert.equal(options.cancelId, 1);
        return confirm.promise;
    };
    const first = invoke('install');
    for (const action of ['install', 'check', 'download']) assert.equal((await invoke(action)).phase, 'ready');
    confirm.resolve({ response: 1 });
    assert.equal((await first).phase, 'ready');
    assert.deepEqual(attempts, []);
    electron.dialog.showMessageBox = async () => ({ response: 0 });
    assert.match((await invoke('install')).message, /停止监控/);
    assert.deepEqual(attempts, []);
    busy = false;
    assert.equal((await invoke('install')).phase, 'ready');
    assert.equal(updates.installing(), false);
    fail = false;
    assert.equal((await invoke('install')).phase, 'installing');
    assert.equal(updates.installing(), true);
    const expected = ['installer', 'w-assistant-Setup-1.8.0-win-x64.exe', sha256];
    assert.deepEqual(attempts, ['reserve', expected, 'release', 'reserve', expected, 'quit']);
});

test('确认窗口等待时页面离开或程序退出，迟到的确认无效', async t => {
    let launched = 0;
    const { electron, invoke, event, updates } = setup(t, {
        reserve: () => () => {}, launch: () => { launched++; }, quit() {}
    });
    await invoke('check');
    await invoke('download');
    for (const change of [() => { event.senderFrame.url = 'https://example.com/'; }, () => updates.stop()]) {
        const confirm = Promise.withResolvers();
        electron.dialog.showMessageBox = () => confirm.promise;
        const result = invoke('install');
        change();
        confirm.resolve({ response: 0 });
        await result;
        event.senderFrame.url = origin + '/';
    }
    assert.equal(launched, 0);
});

test('预加载脚本只桥接固定操作和更新数据，监听器可以取消', async () => {
    const ipcRenderer = new EventEmitter();
    const calls = [];
    ipcRenderer.invoke = async (...args) => calls.push(args);
    let api;
    const contextBridge = { exposeInMainWorld(name, data) { assert.equal(name, 'electronAPI'); api = data.updates; } };
    vm.runInNewContext(fs.readFileSync(require.resolve('../src/presentation/preload'), 'utf8'), {
        process, require: () => ({ ipcRenderer, contextBridge })
    });
    for (const name of ['state', 'check', 'download', 'install']) await api[name]('ignored');
    await api.setAutoCheck(false);
    assert.deepEqual(calls, [['updates:state'], ['updates:check'], ['updates:download'], ['updates:install'], ['updates:auto-check', false]]);
    const seen = [];
    const offChange = api.onChange((...args) => seen.push(args));
    const offOpen = api.onOpen((...args) => seen.push(args));
    ipcRenderer.emit('updates:change', { sender: 'private' }, { phase: 'ready' });
    ipcRenderer.emit('updates:open', { sender: 'private' });
    offChange();
    offOpen();
    assert.deepEqual(seen, [[{ phase: 'ready' }], []]);
    assert.deepEqual(ipcRenderer.eventNames(), []);
});
