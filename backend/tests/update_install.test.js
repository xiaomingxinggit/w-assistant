const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { detectInstallation, acknowledgeUpdate, launchUpdate } = require('../src/presentation/update-install');

const windows = { skip: process.platform !== 'win32' };
const compiler = path.join(process.env.SystemRoot || '', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const buildScript = path.resolve(__dirname, '../scripts/build-update.js');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t) {
    const parent = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(parent, 'w-assistant-update-'));
    const cleanup = [];
    t.after(async () => {
        await Promise.all(cleanup.map(release => release()));
        assert.equal(path.dirname(root), parent);
        await fs.rm(root, { recursive: true, force: true, maxRetries: 8 });
    });
    const appDir = path.join(root, '应用 目录');
    const execPath = path.join(appDir, 'w-小助手.exe');
    const archive = path.join(appDir, 'resources', 'app.asar');
    const native = path.join(appDir, 'resources', 'native');
    const cache = path.join(root, '下载 & 更新', 'stage');
    const wrapper = path.join(root, "免安装 & '自定义 名字'.exe");
    const uninstall = path.join(appDir, 'Uninstall w-小助手.exe');
    await fs.mkdir(native, { recursive: true });
    await fs.mkdir(cache, { recursive: true });
    await fs.writeFile(archive, '');
    await fs.writeFile(execPath, '');
    const runtime = { platform: 'win32', arch: 'x64', execPath, argv: [], env: {}, pid: 0, ppid: 0 };
    return { root, native, archive, cache, wrapper, uninstall, runtime, cleanup };
}

test('recognizes packaged Windows x64 installs and renamed portable wrappers only', async t => {
    const { runtime, archive, wrapper, uninstall, root } = await fixture(t);
    assert.equal(detectInstallation(runtime), undefined);
    await fs.writeFile(uninstall, '');
    assert.equal(detectInstallation(runtime), 'installer');
    assert.equal(detectInstallation({ ...runtime, platform: 'linux' }), undefined);
    assert.equal(detectInstallation({ ...runtime, arch: 'ia32' }), undefined);
    const dev = path.join(path.dirname(runtime.execPath), 'electron.exe');
    await fs.writeFile(dev, '');
    assert.equal(detectInstallation({ ...runtime, execPath: dev }), undefined);
    await fs.rm(archive);
    assert.equal(detectInstallation(runtime), undefined);
    await fs.mkdir(archive);
    assert.equal(detectInstallation(runtime), 'installer', 'Electron can expose app.asar as a directory');
    await fs.rm(uninstall);
    runtime.env.PORTABLE_EXECUTABLE_DIR = root;
    assert.equal(detectInstallation(runtime), undefined);
    runtime.env.PORTABLE_EXECUTABLE_FILE = runtime.execPath;
    runtime.env.PORTABLE_EXECUTABLE_DIR = path.dirname(runtime.execPath);
    assert.equal(detectInstallation(runtime), undefined);
    runtime.env.PORTABLE_EXECUTABLE_FILE = wrapper;
    runtime.env.PORTABLE_EXECUTABLE_DIR = root;
    assert.equal(detectInstallation(runtime), undefined);
    await fs.writeFile(wrapper, '');
    assert.equal(detectInstallation(runtime), 'portable');
    runtime.env.PORTABLE_EXECUTABLE_DIR = path.join(root, 'elsewhere');
    assert.equal(detectInstallation(runtime), undefined);
});

test('an installed app ignores portable variables inherited from the launching process', async t => {
    const { runtime, root, wrapper, uninstall } = await fixture(t);
    await fs.writeFile(uninstall, '');
    await fs.writeFile(wrapper, '');
    runtime.env.PORTABLE_EXECUTABLE_FILE = wrapper;
    runtime.env.PORTABLE_EXECUTABLE_DIR = root;
    runtime.argv = ['--updated'];
    assert.equal(detectInstallation(runtime), 'installer');
    assert.equal(await acknowledgeUpdate('a'.repeat(32), runtime), false);
});

test('writes a one-time receipt only for a valid updated portable launch', async t => {
    const { runtime, root, wrapper, uninstall } = await fixture(t);
    const token = '0123456789abcdef0123456789abcdef';
    const receipt = path.join(root, '.w-assistant-' + token + '.ready');
    await fs.writeFile(uninstall, '');
    runtime.argv = ['--updated'];
    assert.equal(await acknowledgeUpdate(token, runtime), false);
    await fs.rm(uninstall);
    await fs.writeFile(wrapper, '');
    runtime.env.PORTABLE_EXECUTABLE_FILE = wrapper;
    for (const invalid of [undefined, '', '../' + token, token.toUpperCase(), token + '\n']) {
        assert.equal(await acknowledgeUpdate(invalid, runtime), false);
    }
    runtime.argv = ['--updated-fake'];
    assert.equal(await acknowledgeUpdate(token, runtime), false);
    await assert.rejects(fs.access(receipt), { code: 'ENOENT' });
    runtime.argv = ['--updated'];
    assert.equal(await acknowledgeUpdate(token, runtime), true);
    assert.equal(await fs.readFile(receipt, 'utf8'), 'ready');
    await fs.writeFile(receipt, 'stale');
    assert.equal(await acknowledgeUpdate(token, runtime), false);
    assert.equal(await fs.readFile(receipt, 'utf8'), 'stale');
});

let compiledHelper;
async function buildHelper(directory) {
    if (!compiledHelper) {
        const output = path.join(directory, 'native');
        const result = spawnSync(process.execPath, [buildScript, output], { windowsHide: true, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stdout + result.stderr);
        compiledHelper = await fs.readFile(path.join(output, 'UpdateInstall.exe'));
    }
    return compiledHelper;
}

test('builds a standalone x64 helper outside the package tree', windows, async t => {
    const { cache } = await fixture(t);
    const exe = await buildHelper(cache);
    assert.equal(exe.readUInt16LE(exe.readUInt32LE(0x3c) + 4), 0x8664);
});

test('rejects mismatched package names, targets and checksums before starting the helper', async t => {
    const { runtime, uninstall, cache } = await fixture(t);
    await fs.writeFile(uninstall, '');
    const hash = '0'.repeat(64);
    for (const name of [
        'w-assistant-9.1.2-win-x64.exe',
        'w-assistant-Setup-9.1.2-beta-win-x64.exe',
        'w-assistant-Setup-9.1.2-win-arm64.exe',
        'w-assistant-Setup-09.1.2-win-x64.exe'
    ]) {
        const file = path.join(cache, name);
        await fs.writeFile(file, '');
        await assert.rejects(launchUpdate('installer', file, hash, runtime), { code: 'UPDATE_INVALID' });
    }
    const installer = path.join(cache, 'w-assistant-Setup-9.1.2-win-x64.exe');
    await fs.writeFile(installer, '');
    await assert.rejects(launchUpdate('installer', installer, 'wrong', runtime), /更新包/);
    await assert.rejects(launchUpdate('portable', installer, hash, runtime), /更新包/);
    await assert.rejects(launchUpdate('installer', installer, hash, runtime), { code: 'UPDATE_HELPER', message: /助手/ });
    await fs.rm(uninstall);
    runtime.env.PORTABLE_EXECUTABLE_FILE = path.join(cache, 'w-assistant-9.1.2-win-x64.exe');
    await assert.rejects(launchUpdate('portable', runtime.env.PORTABLE_EXECUTABLE_FILE, hash, runtime), /更新包/);
});

let compiledSimulation;
async function buildSimulation(root) {
    if (compiledSimulation) return compiledSimulation;
    const source = path.join(root, 'simulation.cs');
    await fs.writeFile(source, String.raw`
        using System;
        using System.IO;
        using System.Threading;
        class Simulation {
            static int Main(string[] args) {
                var file = System.Reflection.Assembly.GetExecutingAssembly().Location;
                if (args.Length == 1 && args[0] == "wait") {
                    for (int i = 0; i < 1500 && !File.Exists(file + ".exit"); i++) Thread.Sleep(20);
                    return 0;
                }
                string token = Environment.GetEnvironmentVariable("W_ASSISTANT_UPDATE_ACK");
                if (token != null && File.Exists(file + ".early")) return 0;
                string[] variables = {"PORTABLE_EXECUTABLE_FILE", "PORTABLE_EXECUTABLE_DIR", "PORTABLE_EXECUTABLE_APP_FILENAME"};
                foreach (var variable in variables) {
                    if (Environment.GetEnvironmentVariable(variable) != null) File.AppendAllText(file + ".stale", variable);
                }
                if (token != null) File.WriteAllText(file + ".token", token);
                File.AppendAllText(file + ".started", String.Join(" ", args) + "\n");
                for (int i = 0; i < 500 && File.Exists(file + ".hold"); i++) Thread.Sleep(20);
                File.WriteAllText(file + ".finished", "ok");
                return 0;
            }
        }`);
    const binaries = {};
    for (const version of ['current', 'next']) {
        const output = path.join(root, version + '.exe');
        execFileSync(compiler, ['/nologo', '/target:winexe', '/out:' + output, source], { windowsHide: true });
        binaries[version] = await fs.readFile(output);
    }
    compiledSimulation = binaries;
    return binaries;
}

async function simulated(t, mode) {
    const context = await fixture(t);
    const { root, native, cache, wrapper, uninstall, runtime, cleanup } = context;
    const name = mode === 'portable' ? 'w-assistant-9.1.2-win-x64.exe' : 'w-assistant-Setup-9.1.2-win-x64.exe';
    const file = path.join(cache, name);
    const { current, next } = await buildSimulation(root);
    await fs.writeFile(runtime.execPath, current);
    await fs.writeFile(file, next);
    await fs.writeFile(path.join(native, 'UpdateInstall.exe'), await buildHelper(cache));
    if (mode === 'portable') {
        await fs.copyFile(runtime.execPath, wrapper);
        runtime.env.PORTABLE_EXECUTABLE_FILE = wrapper;
        runtime.env.PORTABLE_EXECUTABLE_DIR = root;
    } else {
        await fs.writeFile(uninstall, '');
    }
    async function launch(executable) {
        const child = spawn(executable, ['wait'], { windowsHide: true, stdio: 'ignore', cwd: root });
        const done = new Promise(resolve => child.once('close', resolve));
        await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
        const release = async () => {
            await fs.writeFile(executable + '.exit', '');
            await done;
        };
        cleanup.push(release);
        return { pid: child.pid, release };
    }
    const app = await launch(runtime.execPath);
    const parent = mode === 'portable' ? await launch(wrapper) : undefined;
    runtime.pid = app.pid;
    runtime.ppid = parent?.pid ?? 0;
    return { ...context, file, app, parent, hash: digest(next) };
}

async function waitFor(filename) {
    for (let i = 0; i < 150; i++) {
        const contents = await fs.readFile(filename, 'utf8').catch(() => '');
        if (contents) return contents.trim();
        await delay(60);
    }
    assert.fail('未收到模拟程序的启动记录 ' + filename);
}

test('native verification rejects a changed package and an unrelated wrapper process', windows, async t => {
    const { runtime, file, hash, root } = await simulated(t, 'portable');
    await assert.rejects(launchUpdate('portable', file, '0'.repeat(64), runtime),
        { code: 'UPDATE_INVALID', message: /校验/ });
    await assert.rejects(launchUpdate('portable', file, hash, { ...runtime, ppid: runtime.pid }), /包装|启动/);
    assert.deepEqual((await fs.readdir(root)).filter(name => /\.(started|tmp|bak)$/.test(name)), []);
});

test('losing the authorization pipe cancels staging without replacing the wrapper', windows, async t => {
    const { native, runtime, file, hash, root, wrapper } = await simulated(t, 'portable');
    const original = await fs.readFile(wrapper);
    const result = spawnSync(path.join(native, 'UpdateInstall.exe'), [
        'portable', file, hash, String(runtime.pid), runtime.execPath, String(runtime.ppid), wrapper
    ], { cwd: root, windowsHide: true, input: '', encoding: 'utf8', timeout: 10000 });
    assert.equal(result.stdout.trim(), 'READY');
    assert.equal(result.status, 1);
    assert.deepEqual(await fs.readFile(wrapper), original);
    assert.deepEqual((await fs.readdir(root)).filter(name => /\.(started|tmp|bak)$/.test(name)), []);
});

test('waits for both processes and keeps the backup until the new portable window confirms', windows, async t => {
    const { runtime, file, hash, root, wrapper, app, parent, cleanup } = await simulated(t, 'portable');
    const original = await fs.readFile(wrapper);
    const stale = '.w-assistant-' + '0'.repeat(32) + '.ready';
    await fs.writeFile(path.join(root, stale), 'ready');
    await fs.writeFile(wrapper + '.hold', '');
    cleanup.push(() => fs.rm(wrapper + '.hold', { force: true }));
    await launchUpdate('portable', file, hash, runtime);
    await app.release();
    await delay(250);
    assert.deepEqual(await fs.readFile(wrapper), original);
    await parent.release();
    assert.equal(await waitFor(wrapper + '.started'), '--updated');
    assert.equal(digest(await fs.readFile(wrapper)), hash);
    const token = await waitFor(wrapper + '.token');
    assert.match(token, /^[a-f0-9]{32}$/);
    const backup = (await fs.readdir(root)).find(name => name.endsWith('.bak'));
    assert.ok(backup);
    assert.deepEqual(await fs.readFile(path.join(root, backup)), original);
    assert.equal(await acknowledgeUpdate(token, { ...runtime, argv: ['--updated'] }), true);
    for (let i = 0; i < 60 && (await fs.readdir(root)).includes(backup); i++) await delay(50);
    assert.deepEqual((await fs.readdir(root)).filter(name => /\.(ready|bak|tmp|stale)$/.test(name)), [stale]);
    await fs.rm(wrapper + '.hold');
    await waitFor(wrapper + '.finished');
    assert.equal(await fs.readFile(wrapper + '.started', 'utf8'), '--updated\n');
});

test('invokes only the simulated setup after exit and restarts the installed app once', windows, async t => {
    const { runtime, file, hash, app } = await simulated(t, 'installer');
    await launchUpdate('installer', file, hash, runtime);
    await assert.rejects(fs.access(file + '.started'), { code: 'ENOENT' });
    await app.release();
    assert.equal(await waitFor(file + '.started'), '/S --updated');
    assert.equal(await waitFor(runtime.execPath + '.started'), '--updated');
    for (const executable of [file, runtime.execPath]) {
        await assert.rejects(fs.access(executable + '.token'), { code: 'ENOENT' });
        await assert.rejects(fs.access(executable + '.stale'), { code: 'ENOENT' });
    }
});

test('retries locked files, rolls back damage and early exit, and retains a backup on timeout', windows, async t => {
    const { root, file, hash, wrapper, app, parent } = await simulated(t, 'portable');
    await Promise.all([app.release(), parent.release()]);
    const original = await fs.readFile(wrapper);
    const update = await fs.readFile(file);
    const probe = path.join(root, 'probe.exe');
    const source = path.join(root, 'probe.cs');
    await fs.writeFile(source, `
        using System;
        using System.IO;
        using System.Threading;
        class Probe {
            static int Main(string[] args) {
                var handle = File.Open(args[1], FileMode.Open, FileAccess.Read, FileShare.Read);
                new Thread(() => { Thread.Sleep(400); handle.Dispose(); }).Start();
                try { UpdateInstall.ReplaceAndStart(args[0], args[1], args[2], 500); }
                catch (InvalidOperationException) { return 0; }
                return 1;
            }
        }`);
    execFileSync(compiler, ['/nologo', '/codepage:65001', '/main:Probe', '/r:System.Windows.Forms.dll',
        '/out:' + probe, path.resolve(__dirname, '../native/UpdateInstall.cs'), source], { windowsHide: true });
    const run = () => execFileSync(probe, [file, wrapper, hash], {
        windowsHide: true, timeout: 15000, stdio: 'ignore',
        env: { ...process.env, W_ASSISTANT_UPDATE_ACK: 'stale', PORTABLE_EXECUTABLE_DIR: root,
            PORTABLE_EXECUTABLE_FILE: wrapper, PORTABLE_EXECUTABLE_APP_FILENAME: 'stale' }
    });
    for (const failure of ['damaged', 'early']) {
        await fs.writeFile(file, failure === 'damaged' ? 'invalid' : update);
        if (failure === 'early') await fs.writeFile(wrapper + '.early', '');
        run();
        assert.deepEqual(await fs.readFile(wrapper), original);
        assert.equal(await waitFor(wrapper + '.started'), '--updated');
        assert.deepEqual((await fs.readdir(root)).filter(name => /\.(stale|token|bak)$/.test(name)), []);
        await fs.rm(wrapper + '.started');
        await fs.rm(wrapper + '.finished');
    }
    await fs.rm(wrapper + '.early');
    await fs.writeFile(file, update);
    await fs.writeFile(wrapper + '.hold', '');
    run();
    await fs.rm(wrapper + '.hold');
    assert.equal(await waitFor(wrapper + '.finished'), 'ok');
    assert.equal(digest(await fs.readFile(wrapper)), hash);
    assert.deepEqual(await fs.readFile(file + '.bak'), original);
});
