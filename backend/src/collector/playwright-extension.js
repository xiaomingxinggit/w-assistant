const fs = require('node:fs/promises');
const path = require('node:path');

const PLAYWRIGHT_EXTENSION_ID = 'mmlmfjhmonkocbjadbfplnigmagldckm';
const LEGACY_EXTERNAL_UNINSTALLED = 2;

async function readObject(file) {
    try {
        const resolved = await fs.realpath(file);
        if (path.relative(file, resolved)) throw new Error('Unexpected profile link');
        const value = JSON.parse(await fs.readFile(resolved, 'utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid browser data');
        return value;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
}

async function checkProfile(root) {
    const local = await readObject(path.join(root, 'Local State'));
    const name = local?.profile?.last_used || 'Default';
    if (typeof name !== 'string' || !/^(Default|Profile \d+)$/.test(name)) return { state: 'unknown' };
    const profile = path.join(root, name);
    const secure = await readObject(path.join(profile, 'Secure Preferences'));
    const settings = secure?.extensions?.settings
        ?? (await readObject(path.join(profile, 'Preferences')))?.extensions?.settings;
    const entry = settings?.[PLAYWRIGHT_EXTENSION_ID];
    if (!entry || entry.state === LEGACY_EXTERNAL_UNINSTALLED) return { state: 'missing' };

    const [id, folder, extra] = typeof entry.path === 'string' ? entry.path.split(/[\\/]/) : [];
    const match = /^(\d{1,5}(?:\.\d{1,5}){0,3})_\d+$/.exec(folder);
    if (id !== PLAYWRIGHT_EXTENSION_ID || !match || extra !== undefined) return { state: 'unknown' };
    const manifest = await readObject(path.join(profile, 'Extensions', id, folder, 'manifest.json'));
    if (!manifest) return { state: 'missing' };
    const { version } = manifest;
    if (version !== match[1] || (entry.manifest && entry.manifest.version !== version)) return { state: 'unknown' };

    const reasons = entry.disable_reasons;
    const disabled = entry.state === 0 || (Array.isArray(reasons) ? reasons.length > 0 : reasons > 0);
    return { state: disabled ? 'disabled' : 'installed', version };
}

async function checkPlaywrightExtensions({ platform = process.platform, localAppData = process.env.LOCALAPPDATA } = {}) {
    const check = async (vendor, browser) => {
        if (platform !== 'win32' || !localAppData || !path.isAbsolute(localAppData)) return { state: 'unknown' };
        const root = path.join(localAppData, vendor, browser, 'User Data');
        return checkProfile(root).catch(() => ({ state: 'unknown' }));
    };
    const [chrome, edge] = await Promise.all([check('Google', 'Chrome'), check('Microsoft', 'Edge')]);
    return { chrome, edge, firefox: { state: 'unsupported' } };
}

module.exports = { checkPlaywrightExtensions, PLAYWRIGHT_EXTENSION_ID };
