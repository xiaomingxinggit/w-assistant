const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { checkPlaywrightExtensions } = require('../src/collector/playwright-extension');

const id = 'mmlmfjhmonkocbjadbfplnigmagldckm';
const registration = { path: id + '\\0.7.0_0', manifest: { version: '0.7.0' }, disable_reasons: [] };
const preferences = entry => ({ extensions: { settings: { [id]: entry } } });

async function fixture(t) {
    const localAppData = await fs.mkdtemp(path.join(os.tmpdir(), 'playwright-extension-'));
    t.after(() => fs.rm(localAppData, { recursive: true, force: true }));
    const chrome = path.join(localAppData, 'Google', 'Chrome', 'User Data');
    const edge = path.join(localAppData, 'Microsoft', 'Edge', 'User Data');
    const check = () => checkPlaywrightExtensions({ platform: 'win32', localAppData });
    return { chrome, edge, check, localAppData };
}

async function write(file, value) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
}

async function install(profile, entry = registration, file = 'Secure Preferences') {
    await write(path.join(profile, file), preferences(entry));
    await write(path.join(profile, 'Extensions', id, '0.7.0_0', 'manifest.json'), { version: '0.7.0' });
}

test('checks only each browser’s last profile, defaulting to Default, and returns no profile data', async t => {
    const { chrome, edge, check } = await fixture(t);
    await write(path.join(chrome, 'Local State'), { profile: { last_used: 'Profile 2' } });
    await install(path.join(chrome, 'Profile 2'));
    await install(path.join(edge, 'Default'), { ...registration, state: 1, disable_reasons: 0 }, 'Preferences');
    assert.deepEqual(await check(), {
        chrome: { state: 'installed', version: '0.7.0' },
        edge: { state: 'installed', version: '0.7.0' },
        firefox: { state: 'unsupported' }
    });
    await write(path.join(chrome, 'Local State'), { profile: { last_used: 'Default' } });
    assert.deepEqual((await check()).chrome, { state: 'missing' });
});

test('secure settings take priority over stale ordinary settings and recognize old and new enable flags', async t => {
    const { chrome, check } = await fixture(t);
    const profile = path.join(chrome, 'Default');
    await install(profile, registration, 'Preferences');
    for (const flags of [{ disable_reasons: [1] }, { disable_reasons: 2 }, { state: 0 }]) {
        await write(path.join(profile, 'Secure Preferences'), preferences({ ...registration, ...flags }));
        assert.equal((await check()).chrome.state, 'disabled');
    }
    await write(path.join(profile, 'Secure Preferences'), { extensions: { settings: {} } });
    assert.deepEqual((await check()).chrome, { state: 'missing' });
});

test('fresh profiles and leftover extension directories are missing without a matching active install', async t => {
    const { chrome, edge, check } = await fixture(t);
    assert.equal((await check()).chrome.state, 'missing');
    await install(path.join(chrome, 'Default'), { ...registration, path: id + '\\0.8.0_0', manifest: { version: '0.8.0' } });
    await install(path.join(edge, 'Default'));
    await write(path.join(edge, 'Default', 'Secure Preferences'), { extensions: { settings: { other: registration } } });
    const result = await check();
    assert.deepEqual(result.chrome, { state: 'missing' });
    assert.deepEqual(result.edge, { state: 'missing' });
});

test('legacy external uninstall records do not activate a leftover manifest', async t => {
    const { chrome, check } = await fixture(t);
    await install(path.join(chrome, 'Default'), { ...registration, state: 2 });
    assert.deepEqual((await check()).chrome, { state: 'missing' });
});

test('unreadable data stays unknown without exposing paths or suppressing the other browser', async t => {
    const { chrome, edge, check } = await fixture(t);
    await install(path.join(edge, 'Default'));
    await write(path.join(chrome, 'Local State'), '{');
    assert.deepEqual((await check()).chrome, { state: 'unknown' });
    await write(path.join(chrome, 'Local State'), {});
    await fs.mkdir(path.join(chrome, 'Default', 'Secure Preferences'), { recursive: true });
    const result = await check();
    assert.deepEqual(result.chrome, { state: 'unknown' });
    assert.equal(result.edge.state, 'installed');
});

test('rejects paths outside the profile and never displays arbitrary manifest text', async t => {
    const { chrome, edge, check } = await fixture(t);
    await write(path.join(chrome, 'Local State'), { profile: { last_used: '../outside' } });
    await install(path.join(chrome, '..', 'outside'));
    await install(path.join(edge, 'Default'), { ...registration, path: '../outside' });
    const result = await check();
    assert.deepEqual(result.chrome, { state: 'unknown' });
    assert.deepEqual(result.edge, { state: 'unknown' });
    await install(path.join(edge, 'Default'));
    await write(path.join(edge, 'Default', 'Extensions', id, '0.7.0_0', 'manifest.json'), { version: 'private' });
    assert.deepEqual((await check()).edge, { state: 'unknown' });
});

test('does not guess a Windows profile on other systems or without LOCALAPPDATA', async t => {
    const { chrome, localAppData } = await fixture(t);
    await install(path.join(chrome, 'Default'));
    for (const opts of [{ platform: 'linux', localAppData }, { platform: 'win32', localAppData: '' }]) {
        assert.deepEqual(await checkPlaywrightExtensions(opts), {
            chrome: { state: 'unknown' }, edge: { state: 'unknown' }, firefox: { state: 'unsupported' }
        });
    }
});
