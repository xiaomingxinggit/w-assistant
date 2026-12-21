const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { UpdateManager, checkRelease, releasesPageUrl } = require('../src/presentation/portable-update');

const releases = 'https://github.com/xiaomingxinggit/w-assistant/releases';
const api = 'https://api.github.com/repos/xiaomingxinggit/w-assistant/releases/latest';
const latest = releases + '/latest';
const expanded = releases + '/expanded_assets/v1.10.0';
const current = '1.9.9';
const version = '1.10.0';
const bytes = Buffer.from('updated executable fixture');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const portable = {
    name: 'w-assistant-1.10.0-win-x64.exe',
    browser_download_url: releases + '/download/v1.10.0/w-assistant-1.10.0-win-x64.exe',
    state: 'uploaded', size: bytes.length, digest: 'sha256:' + sha256
};
const installer = {
    ...portable,
    name: 'w-assistant-Setup-1.10.0-win-x64.exe',
    browser_download_url: releases + '/download/v1.10.0/w-assistant-Setup-1.10.0-win-x64.exe'
};
const release = { tag_name: 'v1.10.0', draft: false, prerelease: false, assets: [installer, portable] };

function testManager(t, fetch, mode = 'portable', root) {
    const events = [];
    const manager = new UpdateManager({ current, mode, root, fetch, notify: (state) => events.push(state) });
    t.after(() => manager.stop());
    return { manager, events };
}

test('checking for updates only announces a matching package and never downloads it', async (t) => {
    const requests = [];
    const { manager, events } = testManager(t, async (input, options) => {
        requests.push([input, options.redirect, options.credentials, options.headers.Accept]);
        return Response.json(release);
    });
    assert.deepEqual(manager.state, { current, mode: 'portable', phase: 'idle' });
    assert.equal((await manager.check()).phase, 'available');
    assert.deepEqual(requests, [[api, 'manual', 'omit', 'application/vnd.github+json']]);
    assert.deepEqual(events.map((state) => state.phase), ['checking', 'available']);
    assert.equal(manager.state.version, version);
    assert.equal(manager.state.size, bytes.length);
    assert.equal(manager.state.url, undefined);
    assert.equal(manager.state.sha256, undefined);
});

test('selects the exact Windows x64 package by installation type and numeric stable version', async () => {
    assert.equal(releasesPageUrl, releases);
    const { assetName } = require('../src/presentation/github-release');
    for (const [mode, asset] of [['installer', installer], ['portable', portable]]) {
        assert.equal(assetName(mode, version), asset.name);
        const request = async () => Response.json(release);
        assert.deepEqual(await checkRelease(mode, current, request), {
            version, name: asset.name, url: asset.browser_download_url, size: bytes.length, sha256
        });
        for (const local of [version, '1.10.1', '2.0.0']) {
            assert.equal(await checkRelease(mode, local, request), undefined);
        }
    }
    for (const [mode, local] of [['unknown', version], ['portable', '01.2.3'], ['installer', '1.0.0-beta']]) {
        const request = async () => Response.json(release);
        assert.throws(() => assetName(mode, local));
        await assert.rejects(checkRelease(mode, local, request));
    }
});

test('malformed, prerelease, duplicate or unverified API records cannot fall through to HTML', async () => {
    const invalid = [
        null, { ...release, draft: true }, { ...release, prerelease: true },
        { ...release, draft: undefined }, { ...release, prerelease: null },
        ...['v1.10.0-beta', '1.10.0', 'v01.10.0', 'v1.10.0/extra', 'v1.10.0+1', 'v9999999999.1.0']
            .map((tag_name) => ({ ...release, tag_name })),
        { ...release, assets: [installer] }, { ...release, assets: null },
        { ...release, assets: [portable, { ...portable, state: 'new' }] }
    ];
    for (const patch of [
        { name: 'w-assistant-1.10.0-win-arm64.exe' },
        { browser_download_url: portable.browser_download_url.replace('github.com', 'github.com.example') },
        { browser_download_url: portable.browser_download_url.replace('xiaomingxinggit', 'other') },
        { browser_download_url: portable.browser_download_url.replace('/v1.10.0/', '/v1.8.0/') },
        { digest: undefined }, { digest: 'sha256:bad' }, { digest: [portable.digest] },
        { size: 0 }, { size: 0.1 }, { size: '25' }, { size: 512 * 1024 * 1024 + 1 }, { state: 'new' }
    ]) invalid.push({ ...release, assets: [{ ...portable, ...patch }] });

    for (const info of invalid) {
        const requests = [];
        await assert.rejects(checkRelease('portable', current, async (input) => {
            requests.push(input);
            return Response.json(info);
        }));
        assert.deepEqual(requests, [api]);
    }
    for (const response of [
        new Response('{"tag_name":'), new Response(null, { status: 404 }),
        Response.redirect(latest), new Response(JSON.stringify(release) + ' '.repeat(2 * 1024 * 1024))
    ]) {
        await assert.rejects(checkRelease('portable', current, async () => response));
    }
});

const tagUrl = releases + '/tag/v1.10.0';
function link(asset) {
    return '<a href="' + new URL(asset.browser_download_url).pathname + '">Download</a>';
}

function digest(asset) {
    return '<clipboard-copy id="clipboard-button-sha256:' + sha256 +
        '" aria-label="Copy to clipboard digest for ' + asset.name + '"></clipboard-copy>';
}

function fallbackRequest({ status = 403, redirect = Response.redirect(tagUrl), html, requests = [] }) {
    return async (input, options) => {
        requests.push([input, options.redirect, options.credentials]);
        if (input === api) {
            if (!status) throw new Error('连接失败 https://private.example');
            return new Response(null, { status });
        }
        if (input === latest) return redirect;
        if (input === expanded) return new Response(html);
        throw new Error('Unexpected fallback request');
    };
}

test('API throttling and connection failures use only the same repository and exact HTML asset digest', async () => {
    const html = link(portable) + digest(portable) + link(installer) + digest(installer);
    for (const status of [403, 429, 502, 503, 504, null]) {
        const requests = [];
        const result = await checkRelease('installer', current, fallbackRequest({ status, html, requests }));
        assert.deepEqual(result, { version, name: installer.name, url: installer.browser_download_url, sha256 });
        assert.deepEqual(requests, [api, latest, expanded].map((url) => [url, 'manual', 'omit']));
    }
    const requests = [];
    const redirect = new Response(null, { status: 302, headers: { Location: new URL(tagUrl).pathname } });
    assert.equal(await checkRelease('portable', version, fallbackRequest({ redirect, requests })), undefined);
    assert.deepEqual(requests.map(([url]) => url), [api, latest]);
});

test('HTML fallback rejects malformed and cross-repository redirects before requesting attachments', async () => {
    for (const redirect of [
        Response.redirect(tagUrl.replace('github.com', 'github.com.example')),
        Response.redirect(tagUrl.replace('xiaomingxinggit', 'other')),
        Response.redirect(tagUrl.replace('https:', 'http:')),
        Response.redirect(tagUrl + '/extra'), Response.redirect(tagUrl + '-beta.1'),
        Response.redirect(tagUrl.replace('v1.', 'v01.')), Response.redirect(tagUrl + '?query'),
        new Response(null, { status: 302, headers: { Location: 'http://[' } }),
        new Response(null, { status: 302 }), new Response(null, { headers: { Location: tagUrl } })
    ]) {
        const requests = [];
        await assert.rejects(checkRelease('portable', current, fallbackRequest({ redirect, requests })));
        assert.deepEqual(requests.map(([url]) => url), [api, latest]);
    }
});

test('bounded HTML fallback rejects missing, duplicate, mislabelled or malformed GitHub digest controls', async () => {
    const a = link(portable);
    const copy = digest(portable);
    const multiline = a + copy.replace(' aria-label=', '\naria-label=');
    assert.equal((await checkRelease('portable', current, fallbackRequest({ html: multiline }))).sha256, sha256);
    for (const html of [
        a, copy, a + digest(installer), link(installer) + copy, a + a + copy, a + copy + copy,
        a.replace('href=', 'data-href=') + copy, a + copy.replace(' id=', ' data-id='),
        a.replace('href=', 'href="/other" data-href=') + copy,
        a + copy.replace(' id=', ' value="sha256:wrong" id='),
        a + copy.replace(sha256, sha256.slice(1)),
        a + copy.replace('aria-label=', 'data-aria-label='), a + copy + ' '.repeat(2 * 1024 * 1024)
    ]) {
        await assert.rejects(checkRelease('portable', current, fallbackRequest({ html })));
    }
});

test('check is locked during a request and stopping it blocks fallback and late notifications', async (t) => {
    const pending = Promise.withResolvers();
    const signals = [];
    const { manager, events } = testManager(t, async (_url, options) => {
        signals.push(options.signal);
        return pending.promise;
    });
    const checking = manager.check();
    assert.equal((await manager.check()).phase, 'checking');
    manager.stop();
    assert.equal(signals[0].aborted, true);
    pending.resolve(new Response(null, { status: 403 }));
    await checking;
    await manager.check();
    assert.equal(signals.length, 1);
    assert.deepEqual(events.map((state) => state.phase), ['checking']);
});

test('failed checks can be retried and hide network messages and raw response details', async (t) => {
    let response;
    const { manager } = testManager(t, async () => {
        if (!response) throw new Error('网络错误 https://private.example/');
        return response;
    });
    for (response of [null, new Response('data https://private.example/'), new Response(null, { status: 404 })]) {
        const error = await manager.check();
        assert.equal(error.phase, 'error');
        assert.doesNotMatch(error.message, /网络错误|private/);
    }
    response = Response.json(release);
    assert.equal((await manager.check()).phase, 'available');
    assert.equal(manager.state.message, undefined);
});

async function tempRoot(t) {
    const parent = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(parent, 'w-assistant-updater-test-'));
    t.after(async () => {
        assert.equal(path.dirname(root), parent);
        await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    return root;
}

function packageResponse() {
    return new Response(new ReadableStream({
        start(controller) {
            controller.enqueue(bytes.subarray(0, 5));
            controller.enqueue(bytes.subarray(5));
            controller.close();
        }
    }), { headers: { 'Content-Length': String(bytes.length) } });
}

test('manual installer download streams progress once through trusted redirects into a private directory', async (t) => {
    const root = await tempRoot(t);
    const requests = [];
    const first = 'https://release-assets.githubusercontent.com/fixture?allowed=1';
    const second = 'https://objects.githubusercontent.com/download';
    const { manager, events } = testManager(t, async (url, options) => {
        requests.push([url, options.redirect, options.credentials]);
        if (url === api) return Response.json(release);
        if (url === installer.browser_download_url) return Response.redirect(first);
        if (url === first) return Response.redirect(second);
        if (url === second) return packageResponse();
        throw new Error('Unexpected download');
    }, 'installer', root);

    assert.equal((await manager.download()).phase, 'idle');
    await manager.check();
    const downloading = manager.download();
    assert.equal((await manager.download()).phase, 'downloading');
    assert.equal((await manager.check()).phase, 'downloading');
    assert.equal((await downloading).phase, 'ready');
    assert.deepEqual(requests, [api, installer.browser_download_url, first, second].map((url) => [url, 'manual', 'omit']));
    assert.ok(events.some((state) => state.phase === 'downloading' && state.received === 5));
    assert.equal(manager.state.received, bytes.length);
    assert.equal(manager.state.size, bytes.length);
    assert.equal(manager.state.file, undefined);
    const folders = await fs.readdir(root);
    assert.equal(folders.length, 1);
    assert.match(folders[0], /^package-[a-zA-Z0-9]{6}$/);
    assert.deepEqual(await fs.readFile(path.join(root, folders[0], installer.name)), bytes);
});

test('rejected downloads leave no staged files and allow a verified retry without checking again', async (t) => {
    const root = await tempRoot(t);
    let response;
    const { manager } = testManager(t, async (url) => url === api ? Response.json(release) : response, 'portable', root);
    await manager.check();
    const otherOrigin = new Response(bytes);
    Object.defineProperty(otherOrigin, 'url', { value: 'https://untrusted.example/update.exe' });
    for (response of [
        new Response(null, { status: 503 }), new Response(bytes, { status: 206 }), otherOrigin,
        new Response(bytes, { headers: { 'Content-Length': '3' } }),
        new Response(bytes, { headers: { 'Content-Length': 'not-a-number' } }),
        new Response(bytes.subarray(0, -1)), new Response(Buffer.concat([bytes, Buffer.from('extra')])),
        new Response(Buffer.alloc(bytes.length))
    ]) {
        const state = await manager.download();
        assert.equal(state.phase, 'available');
        assert.ok(state.message);
        assert.equal(state.received, undefined);
        assert.deepEqual(await fs.readdir(root), []);
    }
    assert.match(manager.state.message, /校验/);
    response = packageResponse();
    const result = await manager.download();
    assert.equal(result.phase, 'ready');
    assert.equal(result.message, undefined);
});

test('download stops at untrusted, malformed and excessive redirects without requesting the target', async (t) => {
    const root = await tempRoot(t);
    const requests = [];
    let location;
    const { manager } = testManager(t, async (url) => {
        if (url === api) return Response.json(release);
        requests.push(url);
        return new Response(null, { status: 302, headers: { Location: location } });
    }, 'portable', root);
    await manager.check();
    for (location of [
        'https://github.com/other/repository/releases', 'https://api.github.com/repos/example',
        'https://objects.githubusercontent.com.example/update', 'http://objects.githubusercontent.com/update',
        'https://user@release-assets.githubusercontent.com/update', 'https://objects.githubusercontent.com:4443/update',
        'http://[', ''
    ]) {
        requests.length = 0;
        assert.equal((await manager.download()).phase, 'available');
        assert.deepEqual(requests, [portable.browser_download_url]);
        assert.doesNotMatch(manager.state.message, /https?:/);
    }
    requests.length = 0;
    location = 'https://release-assets.githubusercontent.com/loop';
    assert.equal((await manager.download()).phase, 'available');
    assert.equal(requests.length, 4);
    assert.deepEqual(await fs.readdir(root), []);
});

test('HTML fallback enforces the size cap and verifies the digest even without Content-Length', async (t) => {
    const root = await tempRoot(t);
    const lookup = fallbackRequest({ html: link(portable) + digest(portable) });
    let response;
    const { manager } = testManager(t, async (url, init) => {
        if (url === portable.browser_download_url) return response;
        return lookup(url, init);
    }, 'portable', root);
    assert.equal((await manager.check()).size, undefined);
    for (response of [
        new Response(bytes, { headers: { 'Content-Length': String(512 * 1024 * 1024 + 1) } }),
        new Response(bytes, { headers: { 'Content-Length': '0' } }), new Response(Buffer.alloc(bytes.length))
    ]) {
        assert.equal((await manager.download()).phase, 'available');
    }
    response = new Response(bytes);
    assert.equal((await manager.download()).phase, 'ready');
    assert.equal(manager.state.received, bytes.length);
    assert.equal(manager.state.size, bytes.length);
});

test('unsupported installations and actions before verification cannot download or launch anything', async (t) => {
    const requests = [];
    const launch = t.mock.fn();
    for (const mode of [null, 'unpacked', 'portable']) {
        const { manager } = testManager(t, async (url) => {
            requests.push(url);
            return Response.json(release);
        }, mode);
        await manager.install(launch);
        await manager.check();
        await manager.install(launch);
        if (mode !== 'portable') {
            await manager.download();
            assert.equal(manager.state.phase, 'idle');
        }
    }
    assert.deepEqual(requests, [api]);
    assert.equal(launch.mock.callCount(), 0);
});

test('busy installation keeps the verified package and allows just one launch after retry', async (t) => {
    const root = await tempRoot(t);
    const { manager } = testManager(t, async (url) => url === api ? Response.json(release) : packageResponse(), 'installer', root);
    await manager.check();
    await manager.download();
    const error = Object.assign(new Error('private detail'), { code: 'UPDATE_BUSY' });
    const busy = await manager.install(async () => { throw error; });
    assert.equal(busy.phase, 'ready');
    assert.match(busy.message, /停止监控或转录/);
    const failure = await manager.install(async () => { throw new Error('内部错误 https://private.example/'); });
    assert.equal(failure.phase, 'ready');
    assert.doesNotMatch(failure.message, /内部错误|private/);

    const pending = Promise.withResolvers();
    const launch = t.mock.fn(async () => pending.promise);
    const installing = manager.install(launch);
    assert.equal((await manager.install(launch)).phase, 'installing');
    assert.equal((await manager.check()).phase, 'installing');
    assert.equal((await manager.download()).phase, 'installing');
    assert.equal(launch.mock.callCount(), 1);
    const [mode, file, hash] = launch.mock.calls[0].arguments;
    assert.equal(mode, 'installer');
    assert.equal(path.basename(file), installer.name);
    assert.deepEqual(await fs.readFile(file), bytes);
    assert.equal(hash, sha256);
    pending.resolve();
    assert.equal((await installing).phase, 'installing');
    assert.equal(manager.state.message, undefined);
});

test('an invalid file from the native preflight is discarded and explicit retries replace old packages', async (t) => {
    const root = await tempRoot(t);
    const { manager } = testManager(t, async (url) => url === api ? Response.json(release) : packageResponse(), 'portable', root);
    await manager.check();
    await manager.download();
    const invalid = Object.assign(new Error(), { code: 'UPDATE_INVALID' });
    const state = await manager.install(async () => { throw invalid; });
    assert.equal(state.phase, 'available');
    assert.match(state.message, /重新下载/);
    assert.deepEqual(await fs.readdir(root), []);

    await manager.download();
    const oldFolders = await fs.readdir(root);
    await manager.install(async () => { throw Object.assign(new Error('private'), { code: 'UPDATE_HELPER' }); });
    assert.match(manager.state.message, /权限/);
    assert.doesNotMatch(manager.state.message, /private/);
    assert.equal((await manager.download()).phase, 'ready');
    const folders = await fs.readdir(root);
    assert.equal(folders.length, 1);
    assert.notDeepEqual(folders, oldFolders);
});

test('checks retain a ready file only for the same version and digest, or a failed lookup', async (t) => {
    const root = await tempRoot(t);
    let info = release;
    const { manager } = testManager(t, async (url) => {
        if (url === portable.browser_download_url) return packageResponse();
        if (!info) throw new Error('内部错误 https://private.example/');
        return Response.json(info);
    }, 'portable', root);
    await manager.check();
    await manager.download();
    assert.equal((await manager.check()).phase, 'ready');
    const folders = await fs.readdir(root);
    info = null;
    const result = await manager.check();
    assert.equal(result.phase, 'ready');
    assert.doesNotMatch(result.message, /内部错误|private/);
    assert.deepEqual(await fs.readdir(root), folders);
    info = { ...release, assets: [{ ...portable, digest: 'sha256:' + '1'.repeat(64) }] };
    assert.equal((await manager.check()).phase, 'available');
    assert.equal(manager.state.received, undefined);
    assert.deepEqual(await fs.readdir(root), []);

    info = release;
    await manager.check();
    await manager.download();
    info = { ...release, tag_name: 'v1.9.9', assets: [] };
    const latestState = await manager.check();
    assert.equal(latestState.phase, 'latest');
    assert.equal(latestState.version, undefined);
    assert.equal(latestState.received, undefined);
    assert.deepEqual(await fs.readdir(root), []);
});

test('stop aborts an in-flight transfer, removes partial files and blocks late installation', { timeout: 5000 }, async (t) => {
    const root = await tempRoot(t);
    const started = Promise.withResolvers();
    const events = [];
    const manager = new UpdateManager({
        current, mode: 'portable', root,
        notify(state) {
            events.push(state);
            if (state.received) started.resolve();
        },
        async fetch(url, { signal }) {
            if (url === api) return Response.json(release);
            return new Response(new ReadableStream({
                start(controller) {
                    controller.enqueue(bytes.subarray(0, 5));
                    signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
                }
            }));
        }
    });
    await manager.check();
    const download = manager.download();
    await started.promise;
    manager.stop();
    const count = events.length;
    await download;
    assert.deepEqual(await fs.readdir(root), []);
    const launch = t.mock.fn();
    await manager.install(launch);
    assert.equal(launch.mock.callCount(), 0);
    assert.equal(events.length, count);
});

test('pruning removes only stale staging directories and skips the current verified package', async (t) => {
    const root = await tempRoot(t);
    const { manager } = testManager(t, async (url) => url === api ? Response.json(release) : packageResponse(), 'portable', root);
    await manager.check();
    await manager.download();
    const [active] = await fs.readdir(root);
    const stale = 'package-Old123';
    const fresh = 'package-New123';
    const unrelated = 'package-not-a-temp-folder';
    const file = 'package-File01';
    for (const name of [stale, fresh, unrelated]) await fs.mkdir(path.join(root, name));
    await fs.writeFile(path.join(root, file), 'user file');
    await fs.writeFile(path.join(root, stale, 'UpdateInstall-fixture.exe'), 'obsolete helper');
    for (const name of [stale, unrelated, file, active]) await fs.utimes(path.join(root, name), 1, 1);
    await manager.prune();
    assert.deepEqual((await fs.readdir(root)).sort(), [active, fresh, unrelated, file].sort());
});
