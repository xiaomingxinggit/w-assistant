const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { constants, existsSync, lstatSync } = require('node:fs');
const { copyFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { assetName } = require('./github-release');

function helperError(cause) {
    return Object.assign(new Error('无法启动更新助手，请检查磁盘空间及程序目录权限。', { cause }),
        { code: 'UPDATE_HELPER' });
}

function regularFile(file) {
    try {
        return typeof file === 'string' && path.isAbsolute(file) && lstatSync(file).isFile();
    } catch {
        return false;
    }
}

function samePath(a, b) {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function detectInstallation(runtime = process) {
    const { platform, arch, execPath, env } = runtime;
    if (platform !== 'win32' || arch !== 'x64' || !regularFile(execPath) ||
        path.basename(execPath).toLowerCase() !== 'w-小助手.exe') return;
    const folder = path.dirname(execPath);
    // Electron 的文件系统钩子可能将 app.asar 根路径视为目录。
    if (!existsSync(path.join(folder, 'resources', 'app.asar'))) return;
    if (regularFile(path.join(folder, 'Uninstall w-小助手.exe'))) return 'installer';
    const { PORTABLE_EXECUTABLE_FILE: wrapper, PORTABLE_EXECUTABLE_DIR: directory } = env;
    if (!regularFile(wrapper) || !/\.exe$/i.test(wrapper) || samePath(wrapper, execPath) ||
        (directory && (!path.isAbsolute(directory) || !samePath(directory, path.dirname(wrapper))))) return;
    return 'portable';
}

async function acknowledgeUpdate(token, runtime = process) {
    if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token) ||
        !runtime.argv.includes('--updated') || detectInstallation(runtime) !== 'portable') return false;
    const directory = path.dirname(runtime.env.PORTABLE_EXECUTABLE_FILE);
    try {
        await writeFile(path.join(directory, '.w-assistant-' + token + '.ready'), 'ready', { flag: 'wx' });
        return true;
    } catch {
        return false;
    }
}

function invalidPackage(message = '更新包或当前安装方式无效，请重新检查更新。') {
    return Object.assign(new Error(message), { code: 'UPDATE_INVALID' });
}

async function launchUpdate(mode, file, sha256, runtime = process) {
    if (!mode || detectInstallation(runtime) !== mode || !regularFile(file) ||
        typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw invalidPackage();
    const target = mode === 'portable' ? runtime.env.PORTABLE_EXECUTABLE_FILE : runtime.execPath;
    const name = path.basename(file);
    const version = name.match(/-(\d+\.\d+\.\d+)-/)?.[1];
    let expected;
    try {
        expected = assetName(mode, version);
    } catch {
        throw invalidPackage();
    }
    if (name !== expected || samePath(file, target)) throw invalidPackage();

    // 独立副本不会占用 NSIS 安装目录或便携包装器的临时解压目录。
    const helper = path.join(path.dirname(file), 'UpdateInstall-' + randomUUID() + '.exe');
    const source = path.join(path.dirname(runtime.execPath), 'resources', 'native', 'UpdateInstall.exe');
    let child;
    try {
        if (!regularFile(source)) throw new Error('找不到更新助手。');
        await copyFile(source, helper, constants.COPYFILE_EXCL);
        child = spawn(helper, [mode, file, sha256, String(runtime.pid), runtime.execPath, String(runtime.ppid), target], {
            cwd: path.dirname(file), windowsHide: true, detached: true, stdio: ['pipe', 'pipe', 'ignore']
        });
    } catch (cause) {
        throw helperError(cause);
    }
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => finish(new Error('更新准备超时，当前版本仍可使用。')), 60000);
        let finished = false;
        let ready = false;
        let buffer = '';
        function finish(error) {
            if (finished) return;
            finished = true;
            clearTimeout(timeout);
            child.stdin?.destroy();
            child.stdout?.destroy();
            child.unref();
            if (error) reject(error);
            else resolve();
        }
        const fail = cause => finish(helperError(cause));
        child.once('error', fail);
        child.once('close', fail);
        child.stdin?.on('error', fail);
        child.stdout?.on('error', fail);
        child.stdout?.setEncoding('utf8').on('data', chunk => {
            buffer += chunk;
            if (!buffer.includes('\n')) return;
            const line = buffer.trim();
            buffer = '';
            if (ready && line === 'ACCEPTED') return finish();
            if (line.startsWith('INVALID ')) return finish(invalidPackage(line.slice(8)));
            if (line.startsWith('ERROR ')) return finish(helperError(new Error(line.slice(6))));
            if (ready || line !== 'READY') return fail();
            ready = true;
            child.stdin.end('INSTALL\n');
        });
    });
}

module.exports = { detectInstallation, acknowledgeUpdate, launchUpdate };
