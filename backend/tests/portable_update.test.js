const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { findPortableUpdate, stagePortableUpdate } = require('../src/presentation/portable-update');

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
