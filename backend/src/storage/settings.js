const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { isDeepStrictEqual } = require('node:util');

const resourceKeys = ['documentUrl', 'appToken', 'tableId'];

class FeishuResourcesConflict extends Error {}

function defaultSettingsDir() {
    const home = os.homedir();
    let config = path.join(home, '.config');
    if (process.platform === 'win32') config = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    else if (process.platform === 'darwin') config = path.join(home, 'Library', 'Application Support');
    else if (path.isAbsolute(process.env.XDG_CONFIG_HOME || '')) config = process.env.XDG_CONFIG_HOME;
    return path.join(config, 'w-assistant', 'settings');
}

function runWindowsDpapi(operation, input, signal) {
    const command = Buffer.from(`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$inputBytes = [System.IO.MemoryStream]::new()
try {
    [Console]::OpenStandardInput().CopyTo($inputBytes)
    $result = [System.Security.Cryptography.ProtectedData]::${operation}($inputBytes.ToArray(), $null,
        [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Write([Convert]::ToBase64String($result))
} finally { $inputBytes.Dispose() }
`, 'utf16le').toString('base64');
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return new Promise((resolve, reject) => {
        const failure = () => reject(new Error('Windows 无法处理 App Secret'));
        const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
            windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 10000, signal
        });
        let output = '';
        child.stdout.setEncoding('ascii');
        child.stdout.on('data', (chunk) => { output += chunk; });
        child.on('error', failure);
        child.stdin.on('error', failure);
        child.on('close', (status) => {
            if (status !== 0 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(output)) return failure();
            resolve(output);
        });
        child.stdin.end(input);
    });
}

async function protectSecret(value) {
    if (process.platform !== 'win32') return { scheme: 'owner-only', value };
    return { scheme: 'dpapi-current-user', value: await runWindowsDpapi('Protect', Buffer.from(value, 'utf8')) };
}

async function readSecret(secret, signal) {
    if (!secret?.value) return '';
    if (secret.scheme === 'owner-only' && process.platform !== 'win32') return secret.value;
    if (secret.scheme === 'dpapi-current-user' && process.platform === 'win32') {
        const encoded = await runWindowsDpapi('Unprotect', Buffer.from(secret.value, 'base64'), signal);
        return Buffer.from(encoded, 'base64').toString('utf8');
    }
    throw new Error('无法读取已保存的 App Secret');
}

function validDriveTokens(data) {
    return typeof data?.accessToken === 'string' && data.accessToken.length > 0 &&
        typeof data.refreshToken === 'string' && data.refreshToken.length > 0 && Number.isFinite(data.expiresAt);
}

async function protectDrive(appId, ownerId, tokens) {
    if (!appId || !ownerId || !validDriveTokens(tokens)) throw new Error('个人云盘授权无效，请重新授权。');
    const { accessToken, refreshToken, expiresAt } = tokens;
    return protectSecret(JSON.stringify({ appId, ownerId, accessToken, refreshToken, expiresAt }));
}

async function readDrive(stored, appId, ownerId, signal) {
    if (!stored.drive || stored.appId !== appId || stored.secret?.registeredFor !== appId) return null;
    const data = JSON.parse(await readSecret(stored.drive, signal));
    return validDriveTokens(data) && data.appId === appId && data.ownerId === ownerId ? data : null;
}

function resourceFields(resource = {}) {
    return Object.fromEntries(resourceKeys.map(key => [key, typeof resource[key] === 'string' ? resource[key] : '']));
}

function storedResources(settings) {
    const resources = (settings.resources ?? []).map(item => {
        if (!item || typeof item.id !== 'string' || !item.id) throw new Error('无效的飞书资源链接标识');
        return { id: item.id, ...resourceFields(item) };
    });
    // Older EXEs preserve unknown JSON keys but edit only the first resource's flat fields.
    if (!resourceKeys.some(key => Object.hasOwn(settings, key))) return resources;
    const first = resourceFields(settings);
    const firstId = resources.shift()?.id ?? 'legacy';
    if (Object.values(first).some(Boolean)) resources.unshift({ id: firstId, ...first });
    return resources;
}

function view(settings, includeRevision = false) {
    const resources = storedResources(settings);
    return {
        ...(includeRevision ? { bindingRevision: settings.revision ?? '' } : {}),
        appId: typeof settings.appId === 'string' ? settings.appId : '',
        hasAppSecret: typeof settings.secret?.value === 'string' && Boolean(settings.secret.value),
        ...resourceFields(resources[0]),
        resources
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

async function acquireLock(lockFile, timeout = 5000, signal) {
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
        signal?.throwIfAborted();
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

    async #write(settings) {
        const temporary = path.join(this.directory, `.feishu-${randomUUID()}.tmp`);
        try {
            await fs.writeFile(temporary, JSON.stringify(settings) + '\n', { flag: 'wx', mode: 0o600 });
            await fs.rename(temporary, this.file);
        } finally {
            await fs.rm(temporary, { force: true });
        }
    }

    async read(includeRevision = false) {
        return view(await this.#read(), includeRevision);
    }

    async registration(signal) {
        const { revision = '', registration } = await this.#read();
        if (!registration) return { revision };
        const { appId, openId, secret } = registration;
        const appSecret = signal ? await readSecret(secret, signal) : undefined;
        return { revision, pending: { appId, openId, appSecret } };
    }

    async connectionConfig(draft, signal) {
        const stored = await this.#read();
        const { appId, resources } = view(stored);
        const first = resourceFields(resources[0]);
        const differentTarget = ['documentUrl', 'appToken'].some(key => key in draft && draft[key] !== first[key]);
        const differentApp = stored.secret?.registeredFor && (draft.appId ?? appId) !== stored.secret.registeredFor;
        const appSecret = draft.appSecret ?? (differentApp ? '' : await readSecret(stored.secret, signal));
        return { appId, ...(differentTarget ? {} : first), ...draft, appSecret };
    }

    async driveAccess({ appId, ownerId, signal, refresh }) {
        signal?.throwIfAborted();
        const stored = await this.#read();
        const tokens = await readDrive(stored, appId, ownerId, signal);
        if (!tokens) return '';
        if (tokens.expiresAt > Date.now() + 300000) return tokens.accessToken;
        if (!refresh) return '';
        // 刷新令牌只能使用一次，等待另一进程完成网络请求和凭证保护。
        await acquireLock(this.lock, 25000, signal);
        try {
            const current = await this.#read();
            signal?.throwIfAborted();
            if (current.appId !== appId || !isDeepStrictEqual(stored.secret, current.secret)) return '';
            if (!isDeepStrictEqual(stored.drive, current.drive)) {
                const latest = await readDrive(current, appId, ownerId, signal);
                return latest && latest.expiresAt > Date.now() ? latest.accessToken : '';
            }
            const updated = await refresh(tokens.refreshToken);
            current.drive = await protectDrive(appId, ownerId, updated);
            await this.#write(current);
            return updated.accessToken;
        } finally {
            await fs.rm(this.lock, { force: true });
        }
    }

    async stageRegistration(credentials, revision) {
        const { appId, openId, appSecret } = credentials;
        const staged = { appId, openId, secret: await protectSecret(appSecret) };
        const next = await this.patch({}, { revision, staged, includeRevision: true });
        return next.bindingRevision;
    }

    async patch(changes, { revision, staged, connection, drive, includeRevision = false } = {}) {
        if (!Object.keys(changes).length && !staged && !connection) return this.read(includeRevision);
        const { appSecret, resources, expectedResources, ...metadata } = changes;
        const secret = appSecret ? await protectSecret(appSecret) : null;
        await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
        if (process.platform !== 'win32') {
            const directory = await fs.lstat(this.directory);
            if (!directory.isDirectory() || directory.uid !== process.getuid()) throw new Error('设置目录不属于当前用户');
            if ((directory.mode & 0o777) !== 0o700) await fs.chmod(this.directory, 0o700);
        }
        await acquireLock(this.lock);
        try {
            const stored = await this.#read();
            if ((revision !== undefined && revision !== (stored.revision ?? '')) ||
                (connection === 'activate' && (!stored.registration?.secret?.value || stored.registration.appId !== metadata.appId))) {
                throw new FeishuResourcesConflict('飞书设置已变更，请重新连接。');
            }
            if (connection === 'activate' && drive && stored.registration.openId && stored.registration.openId !== drive.ownerId) {
                throw new FeishuResourcesConflict('个人云盘授权与应用所有者不一致，请重新连接。');
            }
            const current = storedResources(stored);
            if (expectedResources && !isDeepStrictEqual(current, expectedResources)) {
                throw new FeishuResourcesConflict('链接已在其他窗口更新，请重新打开设置后再保存。');
            }
            // 首次建表期间保持同一个设置锁，防止另一窗口切换应用后接收旧应用的链接。
            let next = typeof resources === 'function' ? await resources(view(stored)) : resources ?? current;
            if (!resources && resourceKeys.some(key => key in metadata)) {
                const first = resourceFields({ ...current[0], ...metadata });
                next = current.slice(1);
                if (Object.values(first).some(Boolean)) next.unshift({ id: current[0]?.id ?? 'legacy', ...first });
            }
            const settings = { ...stored, ...metadata, revision: randomUUID(), resources: next, ...resourceFields(next[0]) };
            if (staged) settings.registration = staged;
            else if (connection) delete settings.registration;
            if (connection === 'activate') {
                settings.secret = { ...stored.registration.secret, registeredFor: settings.appId };
            } else if (secret) {
                settings.secret = secret;
            } else if (connection === 'disconnect' && settings.secret?.registeredFor) {
                if (settings.secret.registeredFor === settings.appId) settings.appId = '';
                delete settings.secret;
            } else if (appSecret === '' || (settings.secret?.registeredFor && settings.secret.registeredFor !== settings.appId)) {
                delete settings.secret;
            }
            if (connection === 'activate' && drive) {
                settings.drive = await protectDrive(settings.appId, drive.ownerId, drive);
            } else if (connection === 'activate' || connection === 'disconnect' ||
                appSecret !== undefined || settings.appId !== stored.appId) {
                delete settings.drive;
            }
            await this.#write(settings);
            return view(settings, includeRevision);
        } finally {
            await fs.rm(this.lock, { force: true });
        }
    }
}

module.exports = { FeishuSettings, FeishuResourcesConflict, defaultSettingsDir, runWindowsDpapi, acquireLock };
