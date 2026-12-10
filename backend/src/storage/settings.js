const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function defaultSettingsDir() {
    const home = os.homedir();
    let config = path.join(home, '.config');
    if (process.platform === 'win32') config = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    else if (process.platform === 'darwin') config = path.join(home, 'Library', 'Application Support');
    else if (path.isAbsolute(process.env.XDG_CONFIG_HOME || '')) config = process.env.XDG_CONFIG_HOME;
    return path.join(config, 'w-assistant', 'settings');
}

const protectCommand = Buffer.from(`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$inputBytes = [System.IO.MemoryStream]::new()
try {
    [Console]::OpenStandardInput().CopyTo($inputBytes)
    $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($inputBytes.ToArray(), $null,
        [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Write([Convert]::ToBase64String($encrypted))
} finally { $inputBytes.Dispose() }
`, 'utf16le').toString('base64');

async function protectSecret(value) {
    if (process.platform !== 'win32') return { scheme: 'owner-only', value };
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return new Promise((resolve, reject) => {
        const failure = () => reject(new Error('Windows 无法保护 App Secret'));
        const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', protectCommand], {
            windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 10000
        });
        let output = '';
        child.stdout.setEncoding('ascii');
        child.stdout.on('data', (chunk) => { output += chunk; });
        child.on('error', failure);
        child.stdin.on('error', failure);
        child.on('close', (status) => {
            if (status !== 0 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(output)) return failure();
            resolve({ scheme: 'dpapi-current-user', value: output });
        });
        child.stdin.end(value, 'utf8');
    });
}

function view(settings) {
    const string = (value) => typeof value === 'string' ? value : '';
    return {
        appId: string(settings.appId),
        hasAppSecret: Boolean(string(settings.secret?.value)),
        documentUrl: string(settings.documentUrl),
        appToken: string(settings.appToken),
        tableId: string(settings.tableId)
    };
}

async function removeAbandonedLock(lockFile) {
    const expiry = Date.now() - 30000;
    let owner;
    try {
        if ((await fs.stat(lockFile)).mtimeMs > expiry) return;
        owner = await fs.readFile(lockFile, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
    }
    const match = /^(\d+):([a-f0-9-]{36})$/.exec(owner);
    if (match) {
        try { process.kill(Number(match[1]), 0); return; }
        catch (error) { if (error.code !== 'ESRCH') return; }
    } else if (owner) return;

    const reclaim = `${lockFile}.${match?.[2] || 'empty'}.reclaim`;
    try { await fs.writeFile(reclaim, '', { flag: 'wx', mode: 0o600 }); }
    catch (error) {
        if (error.code === 'EEXIST') return;
        throw error;
    }
    try {
        if ((await fs.stat(lockFile)).mtimeMs <= expiry && await fs.readFile(lockFile, 'utf8') === owner) await fs.unlink(lockFile);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    } finally {
        await fs.rm(reclaim, { force: true });
    }
}

async function acquireLock(lockFile) {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
        let lock;
        try { lock = await fs.open(lockFile, 'wx', 0o600); }
        catch (error) {
            if (error.code !== 'EEXIST') throw error;
            await removeAbandonedLock(lockFile);
            await delay(25);
            continue;
        }
        try { await lock.writeFile(`${process.pid}:${randomUUID()}`); }
        catch (error) {
            await lock.close();
            await fs.rm(lockFile, { force: true });
            throw error;
        }
        await lock.close();
        return;
    }
    throw new Error('等待飞书设置写入超时');
}

class FeishuSettings {
    constructor(directory = defaultSettingsDir()) {
        this.directory = path.resolve(directory);
        this.file = path.join(this.directory, 'feishu.json');
        this.lock = path.join(this.directory, '.feishu.lock');
    }

    async #read() {
        let settings;
        try { settings = JSON.parse(await fs.readFile(this.file, 'utf8')); }
        catch (error) {
            if (error.code === 'ENOENT') return {};
            throw error;
        }
        if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('无效的飞书设置文件');
        return settings;
    }

    async read() {
        return view(await this.#read());
    }

    async patch(changes) {
        if (!Object.keys(changes).length) return this.read();
        const { appSecret, ...metadata } = changes;
        const secret = appSecret ? await protectSecret(appSecret) : null;
        await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
        if (process.platform !== 'win32') {
            const directory = await fs.lstat(this.directory);
            if (!directory.isDirectory() || directory.uid !== process.getuid()) throw new Error('设置目录不属于当前用户');
            if ((directory.mode & 0o777) !== 0o700) await fs.chmod(this.directory, 0o700);
        }
        await acquireLock(this.lock);
        const temporary = path.join(this.directory, `.feishu-${randomUUID()}.tmp`);
        try {
            const settings = { ...await this.#read(), ...metadata };
            if (secret) settings.secret = secret;
            else if (appSecret === '') delete settings.secret;
            await fs.writeFile(temporary, JSON.stringify(settings) + '\n', { flag: 'wx', mode: 0o600 });
            await fs.rename(temporary, this.file);
            return view(settings);
        } finally {
            try { await fs.rm(temporary, { force: true }); }
            finally { await fs.rm(this.lock, { force: true }); }
        }
    }
}

module.exports = { FeishuSettings };
