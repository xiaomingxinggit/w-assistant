const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setImmediate } = require('node:timers/promises');
const { findPortableUpdate, stagePortableUpdate, startPortableUpdate } = require('../src/presentation/portable-update');

const repository = 'xiaomingxinggit/w-assistant';
const releasesPage = `https://github.com/${repository}/releases`;
const latestUrl = `${releasesPage}/latest`;
const releaseApiUrl = (value) => `https://api.github.com/repos/${repository}/releases/tags/v${value}`;
const manifestUrl = (value) => `${releasesPage}/download/v${value}/portable-update.json`;
const currentVersion = '1.9.9';
const version = '1.10.0';
const tag = `v${version}`;
const name = `w-assistant-${version}-win-x64.exe`;
const url = `${releasesPage}/download/${tag}/${name}`;
const bytes = Buffer.from('updated executable fixture');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const update = { version, url, sha256, size: bytes.length };
const manifest = { version, size: bytes.length, sha256 };
const asset = { name, state: 'uploaded', browser_download_url: url, digest: `sha256:${sha256}`, size: bytes.length };
const release = { tag_name: tag, draft: false, prerelease: false, assets: [asset] };

function latestTag(value = version, location = `${releasesPage}/tag/v${value}`) {
    return new Response(null, { status: 302, headers: { Location: location } });
}

function requests(fetch) {
    return fetch.mock.calls.map(({ arguments: [input, options] }) => [options?.method ?? 'GET', String(input)]);
}

async function installedExecutable(t) {
    const parent = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(parent, 'w-assistant-updater-test-'));
    t.after(async () => {
        assert.equal(path.dirname(root), parent);
        await fs.rm(root, { recursive: true, force: true });
    });
    const target = path.join(root, '本地总控.exe');
    await fs.writeFile(target, 'original executable fixture');
    return { root, target };
}

function startUpdateCheck(t, target, confirmRestart, getAvailableVersion = () => version) {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const quit = t.mock.fn();
    const fetch = t.mock.fn(async (input) => {
        const availableVersion = getAvailableVersion();
        if (input === latestUrl) return latestTag(availableVersion);
        if (input === manifestUrl(availableVersion)) return Response.json({ ...manifest, version: availableVersion });
        if (input === url.replaceAll(version, availableVersion)) return new Response(bytes);
        throw new Error(`Unexpected update request: ${input}`);
    });
    const { checkForUpdates, stop } = startPortableUpdate({ target, getVersion: () => currentVersion, confirmRestart, quit, fetch });
    t.after(stop);
    t.mock.timers.tick(5000);
    return { checkForUpdates, quit, fetch, stop };
}

function manualUpdateCheck(t, target, fetch, confirmRestart = t.mock.fn()) {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    const quit = t.mock.fn();
    const { checkForUpdates, stop } = startPortableUpdate({ target, getVersion: () => currentVersion, confirmRestart, quit, fetch });
    t.after(stop);
    return { checkForUpdates, confirmRestart, quit };
}

function observeStagingCleanup(t, root, target) {
    const removeDirectory = fs.rmdir;
    let removed = Promise.withResolvers();
    t.mock.method(fs, 'rmdir', async (directory) => {
        await removeDirectory(directory);
        removed.resolve();
    });
    return async () => {
        await removed.promise;
        removed = Promise.withResolvers();
        assert.deepEqual(await fs.readdir(root), [path.basename(target)]);
    };
}

test('selects the verified Windows x64 asset of a newer stable release', () => {
    assert.deepEqual(findPortableUpdate(release, '1.9.9'), update);
    assert.equal(findPortableUpdate(release, version), null);
    assert.equal(findPortableUpdate(release, '2.0.0'), null);
    assert.equal(findPortableUpdate({ ...release, draft: true }, '1.9.9'), null);
    assert.equal(findPortableUpdate({ ...release, prerelease: true }, '1.9.9'), null);
    assert.equal(findPortableUpdate({ ...release, tag_name: `${tag}-beta.1` }, '1.9.9'), null);
});

test('ignores release assets with a mismatched name, origin, digest, size, or upload state', () => {
    for (const invalid of [
        { name: `w-assistant-${version}-win-arm64.exe` },
        { browser_download_url: url.replace('github.com', 'github.com.example.test') },
        { browser_download_url: url.replace('/xiaomingxinggit/w-assistant/', '/other/w-assistant/') },
        { browser_download_url: url.replace(`/${tag}/`, '/v1.8.0/') },
        { digest: undefined },
        { digest: 'sha256:too-short' },
        { size: 0 },
        { size: 512 * 1024 * 1024 + 1 },
        { state: 'new' }
    ]) {
        assert.equal(findPortableUpdate({ ...release, assets: [{ ...asset, ...invalid }] }, '1.9.9'), null);
    }
});

test('stages the verified download beside a renamed installed executable', async (t) => {
    const { root, target } = await installedExecutable(t);
    const result = await stagePortableUpdate(update, target, async (input) => {
        assert.equal(String(input), url);
        const response = new Response(bytes);
        Object.defineProperty(response, 'url', { value: 'https://release-assets.githubusercontent.com/fixture' });
        return response;
    });
    assert.equal(path.dirname(result.directory), root);
    assert.match(path.basename(result.directory), /^\.w-assistant-update-/);
    assert.equal(result.file, path.join(result.directory, 'update.exe'));
    assert.deepEqual(await fs.readFile(result.file), bytes);
    assert.equal(await fs.readFile(target, 'utf8'), 'original executable fixture');
});

test('a rejected download leaves the installed executable and cleans up staging', async (t) => {
    const { root, target } = await installedExecutable(t);
    const otherOrigin = new Response(bytes);
    Object.defineProperty(otherOrigin, 'url', { value: 'https://untrusted.example/update.exe' });
    for (const response of [
        new Response(null, { status: 503 }),
        new Response(bytes.subarray(0, -1)),
        new Response(Buffer.concat([bytes, Buffer.from('extra')])),
        new Response(Buffer.alloc(bytes.length)),
        otherOrigin
    ]) {
        await assert.rejects(stagePortableUpdate(update, target, async () => response));
        assert.deepEqual(await fs.readdir(root), [path.basename(target)]);
        assert.equal(await fs.readFile(target, 'utf8'), 'original executable fixture');
    }
});

test('asks after verification and only revisits a declined version on a manual check', { timeout: 5000 }, async (t) => {
    const { root, target } = await installedExecutable(t);
    const waitForStagingCleanup = observeStagingCleanup(t, root, target);
    const firstPrompt = Promise.withResolvers();
    const newerPrompt = Promise.withResolvers();
    const decision = Promise.withResolvers();
    const newerVersion = '1.10.1';
    const newerUrl = url.replaceAll(version, newerVersion);
    let available = version;
    const confirmRestart = t.mock.fn(async (checkedVersion) => {
        if (checkedVersion === version) {
            firstPrompt.resolve(checkedVersion);
            return decision.promise;
        }
        newerPrompt.resolve(checkedVersion);
        return false;
    });
    const { checkForUpdates, quit, fetch } = startUpdateCheck(t, target, confirmRestart, () => available);

    assert.equal(await firstPrompt.promise, version);
    const initialRequests = [['HEAD', latestUrl], ['GET', manifestUrl(version)], ['GET', url]];
    assert.deepEqual(requests(fetch), initialRequests);
    assert.equal(fetch.mock.calls[0].arguments[1].redirect, 'manual');
    const staging = (await fs.readdir(root)).find((entry) => entry.startsWith('.w-assistant-update-'));
    assert.ok(staging);
    assert.deepEqual(await fs.readdir(path.join(root, staging)), ['update.exe']);
    assert.deepEqual(await fs.readFile(path.join(root, staging, 'update.exe')), bytes);
    assert.equal(quit.mock.callCount(), 0);

    decision.resolve(false);
    await waitForStagingCleanup();
    t.mock.timers.tick(60 * 60 * 1000 - 5000);
    await setImmediate();
    const scheduledRequests = requests(fetch).slice(initialRequests.length);
    assert.deepEqual(scheduledRequests[0], ['HEAD', latestUrl]);
    assert.ok(scheduledRequests.slice(1).every(([method, input]) => method === 'GET' && input === manifestUrl(version)));

    const beforeManualCheck = fetch.mock.callCount();
    assert.equal((await checkForUpdates()).status, 'deferred');
    await waitForStagingCleanup();
    assert.deepEqual(requests(fetch).slice(beforeManualCheck), initialRequests);

    available = newerVersion;
    const beforeNewVersion = fetch.mock.callCount();
    t.mock.timers.tick(60 * 60 * 1000);
    assert.equal(await newerPrompt.promise, newerVersion);
    assert.deepEqual(requests(fetch).slice(beforeNewVersion), [
        ['HEAD', latestUrl], ['GET', manifestUrl(newerVersion)], ['GET', newerUrl]
    ]);
    await waitForStagingCleanup();
    assert.deepEqual(confirmRestart.mock.calls.map(({ arguments: [value] }) => value), [version, version, newerVersion]);
    assert.equal(quit.mock.callCount(), 0);
    assert.equal(await fs.readFile(target, 'utf8'), 'original executable fixture');
});

test('manual checks use only HEAD for current, older, and missing releases', async (t) => {
    const { target } = await installedExecutable(t);
    let response;
    const fetch = t.mock.fn(async () => response);
    const { checkForUpdates, confirmRestart, quit } = manualUpdateCheck(t, target, fetch);

    for (const value of [currentVersion, '1.8.0']) {
        response = latestTag(value);
        const result = await checkForUpdates();
        assert.equal(result.status, 'up-to-date');
        assert.equal(result.version, currentVersion);
    }
    response = new Response(null, { status: 404 });
    assert.equal((await checkForUpdates()).status, 'unavailable');
    assert.deepEqual(requests(fetch), Array.from({ length: 3 }, () => ['HEAD', latestUrl]));
    assert.ok(fetch.mock.calls.every(({ arguments: [, options] }) => options.redirect === 'manual'));
    assert.equal(confirmRestart.mock.callCount(), 0);
    assert.equal(quit.mock.callCount(), 0);
});

test('latest release rejects cross-repository redirects, non-stable tags, and malformed or failed responses', async (t) => {
    const { target } = await installedExecutable(t);
    const validLocation = `${releasesPage}/tag/${tag}`;
    const responses = [
        latestTag(version, validLocation.replace('github.com', 'github.com.example.test')),
        latestTag(version, validLocation.replace(repository, 'other/w-assistant')),
        latestTag(version, validLocation.replace('https:', 'http:')),
        latestTag(version, 'http://['),
        latestTag(`${version}-beta.1`),
        latestTag('01.10.0'),
        latestTag(version, `${validLocation}/extra`),
        new Response(null, { status: 302 }),
        new Response(null, { status: 200, headers: { Location: validLocation } })
    ];
    let response;
    const fetch = t.mock.fn(async () => response);
    const { checkForUpdates, confirmRestart, quit } = manualUpdateCheck(t, target, fetch);

    for (response of responses) {
        const result = await checkForUpdates();
        assert.ok(['unavailable', 'error'].includes(result.status), `${response.status} ${response.headers.get('location')}`);
    }
    response = new Response(null, { status: 503 });
    const result = await checkForUpdates();
    assert.equal(result.status, 'error');
    assert.match(result.error, /\b503\b/);
    assert.deepEqual(requests(fetch), Array.from({ length: responses.length + 1 }, () => ['HEAD', latestUrl]));
    assert.equal(confirmRestart.mock.callCount(), 0);
    assert.equal(quit.mock.callCount(), 0);
});

test('invalid manifests never trigger the legacy API or download an executable', async (t) => {
    const { target } = await installedExecutable(t);
    const responses = [
        new Response('{"version":', { headers: { 'Content-Type': 'application/json' } }),
        Response.json({ ...manifest, version: '1.10.1' }),
        Response.json({ ...manifest, sha256: 'not-a-sha256' }),
        Response.json({ ...manifest, size: 0 }),
        Response.json({ ...manifest, size: 512 * 1024 * 1024 + 1 }),
        new Response(`${JSON.stringify(manifest)}${' '.repeat(5000)}`)
    ];
    let response;
    const fetch = t.mock.fn(async (input) => input === latestUrl ? latestTag() : response);
    const { checkForUpdates, confirmRestart, quit } = manualUpdateCheck(t, target, fetch);

    for (response of responses) {
        fetch.mock.resetCalls();
        const result = await checkForUpdates();
        assert.ok(['unavailable', 'error'].includes(result.status));
        assert.deepEqual(requests(fetch), [['HEAD', latestUrl], ['GET', manifestUrl(version)]]);
    }
    assert.equal(confirmRestart.mock.callCount(), 0);
    assert.equal(quit.mock.callCount(), 0);
});

test('missing manifest falls back to the verified asset for the exact release tag', async (t) => {
    const { root, target } = await installedExecutable(t);
    const fetch = t.mock.fn(async (input) => {
        if (input === latestUrl) return latestTag();
        if (input === manifestUrl(version)) return new Response(null, { status: 404 });
        if (input === releaseApiUrl(version)) return Response.json(release);
        if (input === url) return new Response(bytes);
        throw new Error(`Unexpected update request: ${input}`);
    });
    const { checkForUpdates, confirmRestart, quit } = manualUpdateCheck(t, target, fetch, t.mock.fn(async () => false));

    assert.deepEqual(await checkForUpdates(), { status: 'deferred', version });
    assert.deepEqual(requests(fetch), [
        ['HEAD', latestUrl], ['GET', manifestUrl(version)], ['GET', releaseApiUrl(version)], ['GET', url]
    ]);
    assert.equal(confirmRestart.mock.calls[0].arguments[0], version);
    assert.equal(quit.mock.callCount(), 0);
    assert.deepEqual(await fs.readdir(root), [path.basename(target)]);
});

test('missing manifest preserves the known newer version when the release API is limited or unverified', async (t) => {
    const otherVersion = '1.10.1';
    const mismatchedRelease = {
        ...release,
        tag_name: `v${otherVersion}`,
        assets: [{ ...asset, name: name.replace(version, otherVersion), browser_download_url: url.replaceAll(version, otherVersion) }]
    };
    const cases = [
        ['primary rate limit', new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } })],
        ['secondary rate limit', new Response(null, { status: 429 })],
        ['missing release metadata', new Response(null, { status: 404 })],
        ['null release metadata', Response.json(null)],
        ['missing digest', Response.json({ ...release, assets: [{ ...asset, digest: undefined }] })],
        ['wrong release tag', Response.json(mismatchedRelease)]
    ];
    for (const [scenario, response] of cases) {
        await t.test(scenario, async (subtest) => {
            const { target } = await installedExecutable(subtest);
            const fetch = subtest.mock.fn(async (input) => {
                if (input === latestUrl) return latestTag();
                if (input === manifestUrl(version)) return new Response(null, { status: 404 });
                return response;
            });
            const { checkForUpdates, confirmRestart, quit } = manualUpdateCheck(subtest, target, fetch);

            assert.deepEqual(await checkForUpdates(), { status: 'unavailable', version });
            assert.deepEqual(requests(fetch), [['HEAD', latestUrl], ['GET', manifestUrl(version)], ['GET', releaseApiUrl(version)]]);
            assert.equal(confirmRestart.mock.callCount(), 0);
            assert.equal(quit.mock.callCount(), 0);
        });
    }
});

test('legacy API cooldown leaves newer static manifests available and honors the reset time', async (t) => {
    const { target } = await installedExecutable(t);
    const newerVersion = '1.10.1';
    const newerUrl = url.replaceAll(version, newerVersion);
    let available = version;
    let fallbackAttempts = 0;
    const fetch = t.mock.fn(async (input) => {
        if (input === latestUrl) return latestTag(available);
        if (input === manifestUrl(version)) return new Response(null, { status: 404 });
        if (input === releaseApiUrl(version)) {
            fallbackAttempts++;
            if (fallbackAttempts > 1) return Response.json(release);
            return new Response(null, { status: 429, headers: {
                'Retry-After': '90', 'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 120)
            } });
        }
        if (input === manifestUrl(newerVersion)) return Response.json({ ...manifest, version: newerVersion });
        if (input === newerUrl || input === url) return new Response(bytes);
        throw new Error(`Unexpected update request: ${input}`);
    });
    const { checkForUpdates, confirmRestart, quit } = manualUpdateCheck(t, target, fetch, t.mock.fn(async () => false));

    const startTime = Date.now();
    const olderRequests = [['HEAD', latestUrl], ['GET', manifestUrl(version)]];
    assert.deepEqual(await checkForUpdates(), { status: 'unavailable', version });
    assert.deepEqual(requests(fetch), [...olderRequests, ['GET', releaseApiUrl(version)]]);

    t.mock.timers.setTime(startTime + 100_000);
    fetch.mock.resetCalls();
    assert.deepEqual(await checkForUpdates(), { status: 'unavailable', version });
    assert.deepEqual(requests(fetch), olderRequests);

    available = newerVersion;
    fetch.mock.resetCalls();
    assert.deepEqual(await checkForUpdates(), { status: 'deferred', version: newerVersion });
    assert.deepEqual(requests(fetch), [['HEAD', latestUrl], ['GET', manifestUrl(newerVersion)], ['GET', newerUrl]]);

    available = version;
    t.mock.timers.setTime(startTime + 121_000);
    fetch.mock.resetCalls();
    assert.deepEqual(await checkForUpdates(), { status: 'deferred', version });
    assert.deepEqual(requests(fetch), [...olderRequests, ['GET', releaseApiUrl(version)], ['GET', url]]);
    assert.deepEqual(confirmRestart.mock.calls.map(({ arguments: [value] }) => value), [newerVersion, version]);
    assert.equal(quit.mock.callCount(), 0);
});

test('a manual check shares the scheduled updater lock', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const { target } = await installedExecutable(t);
    const response = Promise.withResolvers();
    const fetch = t.mock.fn(async () => response.promise);
    const { checkForUpdates, stop } = startPortableUpdate({
        target, getVersion: () => version, confirmRestart: t.mock.fn(), quit: t.mock.fn(), fetch
    });
    t.after(stop);

    const manualCheck = checkForUpdates();
    assert.equal((await checkForUpdates()).status, 'busy');
    t.mock.timers.tick(5000);
    assert.equal(fetch.mock.callCount(), 1);

    response.resolve(latestTag());
    assert.equal((await manualCheck).status, 'up-to-date');

    stop();
    assert.equal((await checkForUpdates()).status, 'stopped');
    assert.equal(fetch.mock.callCount(), 1);
});

test('stopping while awaiting confirmation cancels a late approval', { timeout: 5000 }, async (t) => {
    const { root, target } = await installedExecutable(t);
    const waitForStagingCleanup = observeStagingCleanup(t, root, target);
    const prompt = Promise.withResolvers();
    const decision = Promise.withResolvers();
    const { quit, stop } = startUpdateCheck(t, target, async (_version, signal) => {
        prompt.resolve(signal);
        return decision.promise;
    });

    const signal = await prompt.promise;
    assert.equal(signal.aborted, false);
    stop();
    assert.equal(signal.aborted, true);
    decision.resolve(true);

    await waitForStagingCleanup();
    assert.equal(quit.mock.callCount(), 0);
    assert.equal(await fs.readFile(target, 'utf8'), 'original executable fixture');
});
