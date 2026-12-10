const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const version = '1.2.3';

async function packageFixture(t) {
    const parent = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(parent, 'w-assistant-manifest-test-'));
    t.after(async () => {
        assert.equal(path.dirname(root), parent);
        await fs.rm(root, { recursive: true, force: true });
    });
    const dist = path.join(root, 'dist');
    const script = path.join(root, 'scripts', 'write-portable-manifest.js');
    await fs.mkdir(dist);
    await fs.mkdir(path.dirname(script));
    await fs.copyFile(path.resolve(__dirname, '../scripts/write-portable-manifest.js'), script);
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ version }));
    return {
        dist, buildManifest: () => exec(process.execPath, [script]),
        executable: path.join(dist, `w-assistant-${version}-win-x64.exe`),
        manifest: path.join(dist, 'portable-update.json')
    };
}

test('writes the package version, byte count and SHA-256 of the portable x64 executable', async (t) => {
    const { buildManifest, executable, manifest } = await packageFixture(t);
    await fs.writeFile(executable, 'abc');
    await fs.writeFile(manifest, '{}');
    await buildManifest();
    const source = await fs.readFile(manifest, 'utf8');
    assert.deepEqual(JSON.parse(source), {
        version, size: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    });
    assert.ok(Buffer.byteLength(source, 'utf8') < 150);
});

test('fails for a missing or empty x64 executable without generating a manifest', async (t) => {
    const { dist, buildManifest, executable, manifest } = await packageFixture(t);
    await fs.writeFile(path.join(dist, `w-assistant-${version}-win-arm64.exe`), 'different architecture');
    await assert.rejects(buildManifest, { code: 1, stderr: /ENOENT.*win-x64\.exe/ });
    await fs.writeFile(executable, '');
    await assert.rejects(buildManifest, { code: 1, stderr: /无效.*win-x64\.exe/ });
    await assert.rejects(fs.access(manifest), { code: 'ENOENT' });
});
