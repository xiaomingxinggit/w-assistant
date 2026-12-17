const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(require.resolve('../src/collector/live-browser'), 'utf8');
const token = '023c91fc-f938-4ab3-96be-ded2ea5025f9';
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const firefox = 'C:\\Local\\Mozilla Firefox\\firefox.exe';
const local = { address: '127.0.0.1', port: 31847 };

function host(t, { platform = 'win32', installed = chrome, registry = '', fail = false } = {}) {
    const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Local' };
    const stat = t.mock.fn(async file => {
        if (file !== installed) throw new Error('ENOENT');
        return { isFile: () => true };
    });
    const execFile = t.mock.fn((file, args, options, callback) => {
        if (!registry || !args.includes('/reg:32')) return callback(new Error('No key'));
        callback(null, Buffer.from(registry));
    });
    const unref = t.mock.fn();
    const spawn = t.mock.fn(() => {
        const child = Object.assign(new EventEmitter(), { unref });
        queueMicrotask(() => fail ? child.emit('error', new Error(installed)) : child.emit('spawn'));
        return child;
    });
    const module = {};
    vm.runInNewContext(source, {
        module, process: { platform, env }, TextDecoder,
        require(name) {
            if (name === 'node:child_process') return { spawn, execFile };
            if (name === 'node:fs/promises') return { stat };
            if (name === 'node:path') return require(name);
            if (name === './playwright-extension') return require('../src/collector/playwright-extension');
            throw new Error(name);
        }
    });
    return { ...module.exports, stat, execFile, spawn, unref };
}

test('opens the selected browser in a detached new window with its usual profile', async t => {
    const room = '123456789012345678901234567890';
    const shop = 'https://compass.jinritemai.com/shop/live-overview#w-assistant-live=' + token;
    const live = 'https://compass.jinritemai.com/screen/live/shop?live_room_id=' + room + '#w-assistant-live=' + token;
    for (const [browser, installed, id, flag, url] of [
        ['chrome', chrome, room, '--new-window', live],
        ['edge', edge, '', '--new-window', shop],
        ['firefox', firefox, room, '-new-window', live]
    ]) {
        const { openLiveBrowser, spawn, unref } = host(t, { installed });
        await openLiveBrowser(browser, id, token);
        assert.equal(spawn.mock.callCount(), 1);
        const [exe, args, options] = spawn.mock.calls[0].arguments;
        assert.equal(exe, installed);
        assert.deepEqual([...args], [flag, url]);
        assert.equal(options.detached, true);
        assert.equal(options.stdio, 'ignore');
        assert.ok(!options.shell);
        assert.equal(unref.mock.callCount(), 1);
    }
});

test('opens only the fixed install page once in the selected browser with its usual profile', async t => {
    const userscript = 'http://127.0.0.1:31847/douyin_sentinel.user.js';
    const playwright = 'https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm';
    for (const [browser, installed, kind, flag, url] of [
        ['chrome', chrome, 'userscript', '--new-window', userscript],
        ['edge', edge, 'userscript', '--new-window', userscript],
        ['firefox', firefox, 'userscript', '-new-window', userscript],
        ['chrome', chrome, 'playwright', '--new-window', playwright],
        ['edge', edge, 'playwright', '--new-window', playwright]
    ]) {
        const { openInstallPage, spawn, unref } = host(t, { installed });
        await openInstallPage(browser, kind, local, '--user-data-dir=other');
        assert.equal(spawn.mock.callCount(), 1);
        const [exe, args, options] = spawn.mock.calls[0].arguments;
        assert.equal(exe, installed);
        assert.deepEqual([...args], [flag, url]);
        assert.equal(options.shell, false);
        assert.equal(unref.mock.callCount(), 1);
    }
});

test('only installs the bundled script from a local listening address', async t => {
    const { openInstallPage, spawn } = host(t);
    for (const address of ['https://example.org', { ...local, address: 'other.example' }, { ...local, port: '80?extra' },
        { ...local, port: 0 }, { ...local, port: 65536 }]) {
        await assert.rejects(openInstallPage('chrome', 'userscript', address));
    }
    assert.equal(spawn.mock.callCount(), 0);
    await openInstallPage('chrome', 'userscript', { address: '::1', port: 35124 });
    assert.equal(spawn.mock.calls[0].arguments[1][1], 'http://[::1]:35124/douyin_sentinel.user.js');
});

test('rejects unsupported install targets before looking up any browser', async t => {
    const windows = host(t);
    const other = host(t, { platform: 'linux' });
    for (const args of [['firefox', 'playwright'], ['chrome.exe', 'userscript'], ['toString', 'playwright'],
        ['chrome', 'https://example.org'], ['edge', 'constructor'], ['chrome', ['userscript']], ['edge']]) {
        await assert.rejects(windows.openInstallPage(...args));
    }
    await assert.rejects(other.openInstallPage('chrome', 'userscript'), /Windows/);
    for (const { stat, execFile, spawn } of [windows, other]) {
        assert.equal(stat.mock.callCount() + execFile.mock.callCount() + spawn.mock.callCount(), 0);
    }
});

test('install failures name the selected browser without exposing local paths or falling back', async t => {
    const missing = host(t);
    await assert.rejects(missing.openInstallPage('edge', 'playwright'), /未找到.*Edge/);
    assert.equal(missing.spawn.mock.callCount(), 0);
    const failed = host(t, { installed: firefox, fail: true });
    await assert.rejects(failed.openInstallPage('firefox', 'userscript', local), error => {
        assert.match(error.message, /Firefox/);
        assert.doesNotMatch(error.message, /C:\\/);
        return true;
    });
    assert.equal(failed.spawn.mock.callCount(), 1);
});

test('uses the selected executable from Windows App Paths for a custom install', async t => {
    const installed = 'D:\\我的应用\\Chrome\\chrome.exe';
    const registry = '    (默认)    REG_SZ    "' + installed + '"\r\n';
    const { openLiveBrowser, spawn, execFile } = host(t, { installed, registry });
    await openLiveBrowser('chrome', '7', token);
    assert.equal(spawn.mock.calls[0].arguments[0], installed);
    for (const { arguments: [exe, args, options] } of execFile.mock.calls) {
        assert.equal(exe, 'C:\\Windows\\System32\\reg.exe');
        assert.match(args[1], /\\App Paths\\chrome\.exe$/);
        assert.ok(!options.shell);
    }
});

test('rejects invalid browser, room, token or platform before touching the host', async t => {
    const windows = host(t);
    const other = host(t, { platform: 'linux' });
    for (const args of [['toString', '', token], ['chrome.exe', '', token], ['edge', '1&x=2', token],
        ['firefox', '0', token], ['chrome', '1'.repeat(31), token], ['chrome', 42, token], ['chrome', '', token + '#']]) {
        await assert.rejects(windows.openLiveBrowser(...args));
    }
    await assert.rejects(other.openLiveBrowser('chrome', '', token), /Windows/);
    for (const { stat, execFile, spawn } of [windows, other]) {
        assert.equal(stat.mock.callCount() + execFile.mock.callCount() + spawn.mock.callCount(), 0);
    }
});

test('never falls back to another executable or exposes a failed process path', async t => {
    const installed = 'D:\\Other\\firefox.exe';
    const other = host(t, { installed, registry: '    (Default)    REG_SZ    ' + installed });
    await assert.rejects(other.openLiveBrowser('chrome', '', token), /未找到.*Chrome/);
    assert.equal(other.spawn.mock.callCount(), 0);
    await assert.rejects(host(t, { fail: true }).openLiveBrowser('chrome', '', token), error => {
        assert.match(error.message, /Chrome/);
        assert.doesNotMatch(error.message, /Program Files/);
        return true;
    });
});
