const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setImmediate } = require('node:timers/promises');
const { findPortableUpdate, stagePortableUpdate, startPortableUpdate } = require('../src/presentation/portable-update');

const version = '1.10.0';
const tag = `v${version}`;
const name = `w-assistant-${version}-win-x64.exe`;
const url = `https://github.com/xiaomingxinggit/w-assistant/releases/download/${tag}/${name}`;
const bytes = Buffer.from('updated executable fixture');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const update = { version, url, sha256, size: bytes.length };
const asset = { name, state: 'uploaded', browser_download_url: url, digest: `sha256:${sha256}`, size: bytes.length };
const release = { tag_name: tag, draft: false, prerelease: false, assets: [asset] };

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

function startUpdateCheck(t, target, confirmRestart, getRelease = () => release) {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const quit = t.mock.fn();
    const fetch = t.mock.fn(async (input) => input.endsWith('/releases/latest')
        ? Response.json(getRelease())
        : new Response(bytes));
    const { checkForUpdates, stop } = startPortableUpdate({ target, getVersion: () => '1.9.9', confirmRestart, quit, fetch });
    t.after(stop);
    t.mock.timers.tick(5000);
    return { checkForUpdates, quit, fetch, stop };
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
    let available = release;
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
    const staging = (await fs.readdir(root)).find((entry) => entry.startsWith('.w-assistant-update-'));
    assert.ok(staging);
    assert.deepEqual(await fs.readdir(path.join(root, staging)), ['update.exe']);
    assert.deepEqual(await fs.readFile(path.join(root, staging, 'update.exe')), bytes);
    assert.equal(quit.mock.callCount(), 0);

    decision.resolve(false);
    await waitForStagingCleanup();
    t.mock.timers.tick(60 * 60 * 1000 - 5000);
    await setImmediate();
    assert.equal(fetch.mock.callCount(), 3);

    assert.equal((await checkForUpdates()).status, 'deferred');
    await waitForStagingCleanup();
    assert.equal(fetch.mock.callCount(), 5);

    available = {
        ...release,
        tag_name: `v${newerVersion}`,
        assets: [{ ...asset, name: name.replace(version, newerVersion), browser_download_url: newerUrl }]
    };
    t.mock.timers.tick(60 * 60 * 1000);
    assert.equal(await newerPrompt.promise, newerVersion);
    await waitForStagingCleanup();
    assert.deepEqual(confirmRestart.mock.calls.map(({ arguments: [value] }) => value), [version, version, newerVersion]);
    assert.equal(quit.mock.callCount(), 0);
    assert.equal(await fs.readFile(target, 'utf8'), 'original executable fixture');
});

test('manual checks report current version, unavailable release metadata, and request failure', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const { target } = await installedExecutable(t);
    const currentVersion = '1.9.9';
    let response = Response.json({ ...release, tag_name: `v${currentVersion}` });
    const fetch = t.mock.fn(async () => response);
    const confirmRestart = t.mock.fn();
    const quit = t.mock.fn();
    const { checkForUpdates, stop } = startPortableUpdate({ target, getVersion: () => currentVersion, confirmRestart, quit, fetch });
    t.after(stop);

    const current = await checkForUpdates();
    assert.equal(current.status, 'up-to-date');
    assert.equal(current.version, currentVersion);
    response = Response.json({ ...release, assets: [] });
    const unavailable = await checkForUpdates();
    assert.equal(unavailable.status, 'unavailable');
    assert.equal(unavailable.version, version);
    response = new Response(null, { status: 404 });
    assert.equal((await checkForUpdates()).status, 'unavailable');
    response = new Response(null, { status: 403 });
    const error = await checkForUpdates();
    assert.equal(error.status, 'error');
    assert.match(error.error, /\b403\b/);
    response = new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
    const limited = await checkForUpdates();
    assert.equal(limited.status, 'error');
    assert.match(limited.error, /限制了查询频率/);
    assert.equal(fetch.mock.callCount(), 5);
    for (const call of fetch.mock.calls) assert.match(call.arguments[0], /\/releases\/latest$/);
    assert.equal(confirmRestart.mock.callCount(), 0);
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

    response.resolve(Response.json(release));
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
