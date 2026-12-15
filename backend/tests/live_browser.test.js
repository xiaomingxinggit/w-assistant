const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(require.resolve('../src/collector/live-browser'), 'utf8');
const token = '023c91fc-f938-4ab3-96be-ded2ea5025f9';
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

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
            throw new Error(name);
        }
    });
    return { ...module.exports, stat, execFile, spawn, unref };
}

test('opens the selected browser in a detached new window with its usual profile', async t => {
    const room = '123456789012345678901234567890';
    const shop = 'https://compass.jinritemai.com/shop#w-assistant-live=' + token;
    const live = 'https://compass.jinritemai.com/screen/live/shop?live_room_id=' + room + '#w-assistant-live=' + token;
    for (const [browser, installed, id, flag, url] of [
        ['chrome', chrome, room, '--new-window', live],
        ['edge', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', '', '--new-window', shop],
        ['firefox', 'C:\\Local\\Mozilla Firefox\\firefox.exe', room, '-new-window', live]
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
