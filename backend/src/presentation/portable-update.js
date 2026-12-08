const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createWriteStream, writeFileSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { setTimeout: sleep } = require('node:timers/promises');

const repository = 'xiaomingxinggit/w-assistant';
const releasesPageUrl = `https://github.com/${repository}/releases`;
const latestReleaseUrl = `https://api.github.com/repos/${repository}/releases/latest`;
const downloadHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const maxDownloadBytes = 512 * 1024 * 1024;
const startDelay = 5000;
const checkInterval = 60 * 60 * 1000;

function assetName(version) {
    return `w-assistant-${version}-win-x64.exe`;
}

function assetUrl(version) {
    return `${releasesPageUrl}/download/v${version}/${assetName(version)}`;
}

function inspectPortableRelease(release, currentVersion) {
    if (release?.draft || release?.prerelease || !Array.isArray(release?.assets) ||
        typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v')) return { status: 'unavailable' };

    const version = release.tag_name.slice(1);
    if (!versionPattern.test(version) || !versionPattern.test(currentVersion)) return { status: 'unavailable' };
    const installed = currentVersion.split('.').map(Number);
    const available = version.split('.').map(Number);
    const difference = available.findIndex((part, index) => part !== installed[index]);
    if (difference < 0 || available[difference] < installed[difference]) {
        return { status: 'up-to-date', version: currentVersion };
    }

    const url = assetUrl(version);
    const asset = release.assets.find((item) => item?.name === assetName(version) && item.state === 'uploaded');
    const sha256 = /^sha256:([a-f0-9]{64})$/i.exec(asset?.digest)?.[1]?.toLowerCase();
    const size = asset?.size;
    if (asset?.browser_download_url !== url || !sha256 || !Number.isSafeInteger(size) || size <= 0 || size > maxDownloadBytes) {
        return { status: 'unavailable', version };
    }
    return { status: 'available', update: { version, url, sha256, size } };
}

function findPortableUpdate(release, currentVersion) {
    return inspectPortableRelease(release, currentVersion).update ?? null;
}

async function discardStage({ directory, file }) {
    await fs.rm(file, { force: true });
    await fs.rm(path.join(directory, 'ready'), { force: true });
    await fs.rmdir(directory);
}

async function stagePortableUpdate(update, target, fetch, signal) {
    if (!versionPattern.test(update.version) || update.url !== assetUrl(update.version) ||
        !/^[a-f0-9]{64}$/.test(update.sha256) || !Number.isSafeInteger(update.size) ||
        update.size <= 0 || update.size > maxDownloadBytes) throw new Error('无效的 EXE 发布资产');
    if (!path.isAbsolute(target) || path.extname(target).toLowerCase() !== '.exe' || !(await fs.lstat(target)).isFile()) {
        throw new Error('无法确认当前便携版 EXE 路径');
    }

    const directory = await fs.mkdtemp(path.join(path.dirname(target), '.w-assistant-update-'));
    const file = path.join(directory, 'update.exe');
    try {
        const timeout = AbortSignal.timeout(5 * 60 * 1000);
        const response = await fetch(update.url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, credentials: 'omit' });
        if (!response.ok || !response.body) throw new Error(`EXE 下载失败（HTTP ${response.status}）`);
        if (response.url) {
            const finalUrl = new URL(response.url);
            if (finalUrl.protocol !== 'https:' || !downloadHosts.has(finalUrl.host)) {
                throw new Error('EXE 下载地址不属于 GitHub');
            }
        }

        const hash = createHash('sha256');
        let size = 0;
        const verify = new Transform({
            transform(chunk, encoding, callback) {
                size += chunk.length;
                if (size > update.size) return callback(new Error('EXE 下载大小与发布记录不符'));
                hash.update(chunk);
                callback(null, chunk);
            }
        });
        await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(file, { flags: 'wx' }));
        if (size !== update.size || hash.digest('hex') !== update.sha256) throw new Error('EXE 下载校验失败');
        return { directory, file };
    } catch (error) {
        await discardStage({ directory, file }).catch(() => {});
        throw error;
    }
}

async function launchInstaller(staged, target, sha256) {
    const script = await fs.readFile(path.join(__dirname, 'replace-portable.ps1'), 'utf8');
    const command = Buffer.from(script, 'utf16le').toString('base64');
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const installer = spawn(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
        env: {
            ...process.env,
            W_ASSISTANT_UPDATE_TARGET: target,
            W_ASSISTANT_UPDATE_FILE: staged.file,
            W_ASSISTANT_UPDATE_SHA256: sha256,
            W_ASSISTANT_UPDATE_PID: String(process.pid)
        }
    });

    let failure;
    installer.once('error', (error) => { failure = error; });
    installer.once('exit', (code) => { failure = new Error(`EXE 更新进程提前退出（${code}）`); });
    const ready = path.join(staged.directory, 'ready');
    const deadline = Date.now() + 30000;
    try {
        while (!failure && Date.now() < deadline) {
            if (await fs.access(ready).then(() => true, () => false)) {
                installer.unref();
                return installer;
            }
            await sleep(100);
        }
        throw failure ?? new Error('EXE 更新进程启动超时');
    } catch (error) {
        installer.kill();
        throw error;
    }
}

function startPortableUpdate({ target, getVersion, confirmRestart, quit, fetch }) {
    const controller = new AbortController();
    const { signal } = controller;
    const deferredVersions = new Set();
    let checking = false;

    const check = async (manual = false) => {
        if (signal.aborted) return { status: 'stopped' };
        if (checking) return { status: 'busy' };
        checking = true;
        let staged;
        try {
            const response = await fetch(latestReleaseUrl, {
                headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'w-assistant' },
                redirect: 'error',
                credentials: 'omit',
                signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
            });
            if (response.status === 404) return { status: 'unavailable' };
            if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
                throw new Error(`GitHub 暂时限制了查询频率（HTTP ${response.status}）`);
            }
            if (!response.ok) throw new Error(`GitHub Release 查询失败（HTTP ${response.status}）`);
            const result = inspectPortableRelease(await response.json(), getVersion());
            if (signal.aborted) return { status: 'stopped' };
            if (result.status !== 'available') return result;
            const { update } = result;
            if (!manual && deferredVersions.has(update.version)) return { status: 'deferred', version: update.version };

            staged = await stagePortableUpdate(update, target, fetch, signal);
            if (signal.aborted) return { status: 'stopped' };
            const confirmed = await confirmRestart(update.version, signal);
            if (signal.aborted) return { status: 'stopped' };
            if (confirmed !== true) {
                deferredVersions.add(update.version);
                return { status: 'deferred', version: update.version };
            }

            const installer = await launchInstaller(staged, target, update.sha256);
            if (signal.aborted) {
                installer.kill();
                return { status: 'stopped' };
            }
            try {
                writeFileSync(path.join(staged.directory, 'install'), '', { flag: 'wx' });
            } catch (error) {
                installer.kill();
                throw error;
            }
            staged = null;
            stop();
            quit();
            return { status: 'installing', version: update.version };
        } catch (error) {
            if (signal.aborted) return { status: 'stopped' };
            const message = error?.message || String(error);
            console.warn('[EXE 更新]', message);
            return { status: 'error', error: message };
        } finally {
            if (staged) await discardStage(staged).catch(() => {});
            checking = false;
        }
    };

    const skipStartup = process.env.W_ASSISTANT_SKIP_UPDATE_ONCE === '1';
    delete process.env.W_ASSISTANT_SKIP_UPDATE_ONCE;
    const startup = skipStartup ? null : setTimeout(check, startDelay);
    const interval = setInterval(check, checkInterval);
    function stop() {
        controller.abort();
        clearTimeout(startup);
        clearInterval(interval);
    }
    return { checkForUpdates: () => check(true), stop };
}

module.exports = { releasesPageUrl, findPortableUpdate, stagePortableUpdate, startPortableUpdate };
