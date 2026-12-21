const { createHash } = require('node:crypto');
const { open } = require('node:fs/promises');

const repository = 'xiaomingxinggit/w-assistant';
const releasesPageUrl = 'https://github.com/' + repository + '/releases';
const latestApiUrl = 'https://api.github.com/repos/' + repository + '/releases/latest';
const maxMetadataBytes = 2 * 1024 * 1024;
const maxDownloadBytes = 512 * 1024 * 1024;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const downloadHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const versionPattern = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const digestError = '无法核对该版本的更新文件和 SHA-256 校验值。';

class ReleaseError extends Error {}

function versionParts(value) {
    if (typeof value !== 'string' || !versionPattern.test(value)) throw new ReleaseError('无法核对正式版版本号。');
    return value.split('.').map(Number);
}

function assetName(mode, version) {
    versionParts(version);
    if (!['installer', 'portable'].includes(mode)) throw new ReleaseError('无法确认当前安装方式。');
    return 'w-assistant-' + (mode === 'installer' ? 'Setup-' : '') + version + '-win-x64.exe';
}

function newerAsset(mode, current, tag) {
    if (typeof tag !== 'string' || !tag.startsWith('v')) throw new ReleaseError('GitHub 正式版标签无效。');
    const version = tag.slice(1);
    const local = versionParts(current);
    const name = assetName(mode, version);
    const remote = version.split('.').map(Number);
    const difference = remote.findIndex((part, index) => part !== local[index]);
    if (difference < 0 || remote[difference] < local[difference]) return;
    return { version, name, url: releasesPageUrl + '/download/' + tag + '/' + name };
}

function options(accept, timeout, signal) {
    const deadline = AbortSignal.timeout(timeout);
    return {
        redirect: 'manual', credentials: 'omit', cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        headers: { Accept: accept, 'User-Agent': 'w-assistant' }
    };
}

function validSize(size) {
    return Number.isSafeInteger(size) && size > 0 && size <= maxDownloadBytes;
}

async function cancel(response) {
    await response.body?.cancel().catch(() => {});
}

function fromRequest(response, url) {
    return !response.redirected && (!response.url || response.url === url);
}

async function readMetadata(response, url) {
    if (response.status !== 200 || !response.body || !fromRequest(response, url) ||
        Number(response.headers.get('content-length')) > maxMetadataBytes) {
        await cancel(response);
        throw new ReleaseError('GitHub 正式版查询失败，请稍后重试。');
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
        length += chunk.byteLength;
        if (length > maxMetadataBytes) throw new ReleaseError('GitHub 发布信息超出大小限制。');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

// 限流时仅采用 GitHub 生成的附件列表，不能从用户编辑的发布说明提取校验值。
async function checkReleasePage(mode, current, request, signal) {
    signal?.throwIfAborted();
    const init = options('text/html', 18000, signal);
    const latest = releasesPageUrl + '/latest';
    const response = await request(latest, init);
    await cancel(response);
    const location = response.headers.get('location');
    if (!fromRequest(response, latest) || !redirectStatuses.has(response.status) || !location) {
        throw new ReleaseError('暂时无法连接 GitHub 发布页，请稍后重试。');
    }
    const prefix = releasesPageUrl + '/tag/';
    const target = new URL(location, latest).href;
    if (!target.startsWith(prefix)) throw new ReleaseError(digestError);
    const item = newerAsset(mode, current, target.slice(prefix.length));
    if (!item) return;
    init.signal.throwIfAborted();
    const url = releasesPageUrl + '/expanded_assets/v' + item.version;
    const html = await readMetadata(await request(url, init), url);
    const href = new URL(item.url).pathname;
    const label = 'Copy to clipboard digest for ' + item.name;
    const links = html.match(/<a\s[^<>]*>/gi)?.filter((tag) => /\shref="([^"]*)"/.exec(tag)?.[1] === href);
    const controls = html.match(/<clipboard-copy\s[^<>]*>/gi)
        ?.filter((tag) => /\saria-label="([^"]*)"/.exec(tag)?.[1] === label);
    if (links?.length !== 1 || controls?.length !== 1) throw new ReleaseError(digestError);
    const sha256 = /\sid="clipboard-button-sha256:([a-f0-9]{64})"/i.exec(controls[0])?.[1];
    const value = /\svalue="([^"]*)"/.exec(controls[0])?.[1];
    if (!sha256 || (value !== undefined && value !== 'sha256:' + sha256)) throw new ReleaseError(digestError);
    return { ...item, sha256: sha256.toLowerCase() };
}

async function checkRelease(mode, current, request = fetch, signal) {
    signal?.throwIfAborted();
    let metadata;
    try {
        const response = await request(latestApiUrl, options('application/vnd.github+json', 15000, signal));
        if ([403, 429, 502, 503, 504].includes(response.status)) await cancel(response);
        else metadata = await readMetadata(response, latestApiUrl);
    } catch (error) {
        if (error instanceof ReleaseError) throw error;
    }
    if (metadata === undefined) return checkReleasePage(mode, current, request, signal);
    const info = JSON.parse(metadata);
    if (info?.draft !== false || info.prerelease !== false) throw new ReleaseError('尚未发布正式版。');
    const item = newerAsset(mode, current, info.tag_name);
    if (!item) return;
    if (!Array.isArray(info.assets)) throw new ReleaseError(digestError);
    const matches = info.assets.filter((asset) => asset?.name === item.name);
    const asset = matches[0];
    if (matches.length !== 1 || asset.state !== 'uploaded' || asset.browser_download_url !== item.url ||
        !validSize(asset.size) || typeof asset.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
        throw new ReleaseError(digestError);
    }
    return { ...item, sha256: asset.digest.slice(7).toLowerCase(), size: asset.size };
}

async function fetchDownload(url, request, init) {
    for (let redirects = 0; ; redirects++) {
        init.signal.throwIfAborted();
        const response = await request(url, init);
        if (fromRequest(response, url) && response.status === 200 && response.body) return response;
        await cancel(response);
        if (!fromRequest(response, url) || !redirectStatuses.has(response.status) || redirects >= 3) {
            throw new ReleaseError('GitHub 下载失败，请稍后重试。');
        }
        const target = new URL(response.headers.get('location'));
        if (target.protocol !== 'https:' || target.port || target.username || target.password || !downloadHosts.has(target.hostname)) {
            throw new ReleaseError('更新文件指向了非预期地址，已停止下载。');
        }
        url = target.href;
    }
}

async function downloadAsset(item, file, request = fetch, progress, signal) {
    const init = options('application/octet-stream', 15 * 60_000, signal);
    const writer = await open(file, 'wx');
    try {
        const response = await fetchDownload(item.url, request, init);
        const length = response.headers.get('content-length');
        const size = length === null ? item.size : Number(length);
        if (length !== null && (!/^\d+$/.test(length) || !validSize(size) || (item.size && item.size !== size))) {
            await cancel(response);
            throw new ReleaseError('更新文件大小与发布记录不符，请重新下载。');
        }
        const hash = createHash('sha256');
        let received = 0;
        let last = 0;
        for await (const chunk of response.body) {
            init.signal.throwIfAborted();
            received += chunk.byteLength;
            if (received > (size ?? maxDownloadBytes)) throw new ReleaseError('更新文件超出大小限制，请重新下载。');
            hash.update(chunk);
            await writer.writeFile(chunk);
            const now = Date.now();
            if (now - last >= 120) {
                progress(received, size);
                last = now;
            }
        }
        if (!received || (size !== undefined && received !== size) || hash.digest('hex') !== item.sha256) {
            throw new ReleaseError('更新文件校验失败，请重新下载。');
        }
        await writer.sync();
        return received;
    } finally {
        await writer.close();
    }
}

module.exports = { ReleaseError, releasesPageUrl, assetName, checkRelease, downloadAsset };
