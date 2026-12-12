const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { defaultSettingsDir, runWindowsDpapi } = require('../../storage/settings');
const { ReportError, origin } = require('./network');
const { registerReportScripts, enterFromDoudian, prepareReportPage } = require('./entry');

function profileName(profile) {
    if (typeof profile !== 'string' || !/^(Default|Profile [1-9]\d{0,3})$/.test(profile)) {
        throw new ReportError('请选择有效的 Chrome 配置');
    }
    return profile;
}

function tokenValue(input) {
    const value = typeof input === 'string' ? input.trim().replace(/^PLAYWRIGHT_MCP_EXTENSION_TOKEN\s*=\s*/, '') : '';
    if (!/^[A-Za-z0-9_-]{32,256}={0,2}$/.test(value)) throw new ReportError('请检查扩展 Token 格式');
    return value;
}

async function replaceFile(file, bytes) {
    const tmp = file + '.' + randomUUID();
    try {
        await fs.writeFile(tmp, bytes, { mode: 0o600, flag: 'wx' });
        await fs.rename(tmp, file);
    } finally {
        await fs.rm(tmp, { force: true });
    }
}

class BrowserSettings {
    constructor(dir = defaultSettingsDir(), dpapi = runWindowsDpapi) {
        this.dir = dir;
        this.profileFile = path.join(dir, 'chrome-profile.txt');
        this.tokenFile = path.join(dir, 'playwright-token.dpapi');
        this.dpapi = dpapi;
    }

    async view() {
        let profile = 'Default';
        let hasToken = false;
        try { profile = profileName(await fs.readFile(this.profileFile, 'utf8')); }
        catch (err) { if (err.code !== 'ENOENT') throw err; }
        try { hasToken = (await fs.stat(this.tokenFile)).size > 0; }
        catch (err) { if (err.code !== 'ENOENT') throw err; }
        return { profile, hasToken };
    }

    async read(signal) {
        const { profile, hasToken } = await this.view();
        if (!hasToken) return { profile, token: '' };
        try {
            const data = await this.dpapi('Unprotect', await fs.readFile(this.tokenFile), signal);
            return { profile, token: tokenValue(Buffer.from(data, 'base64').toString('utf8')) };
        } catch {
            throw new ReportError('无法解密扩展 Token，请在当前 Windows 账户下重新保存');
        }
    }

    async patch(body) {
        if (!Object.keys(body).length || Object.keys(body).some(key => !['profile', 'token', 'clearToken'].includes(key))
            || ('clearToken' in body && (body.clearToken !== true || 'token' in body))) {
            throw new ReportError('连接设置参数无效');
        }
        const original = await this.view();
        const profile = 'profile' in body ? profileName(body.profile) : original.profile;
        let encrypted;
        if ('token' in body) {
            const token = tokenValue(body.token);
            try {
                encrypted = Buffer.from(await this.dpapi('Protect', Buffer.from(token, 'utf8')), 'base64');
            } catch {
                throw new ReportError('无法加密扩展 Token，请检查 Windows 用户账户');
            }
        }
        await fs.mkdir(this.dir, { recursive: true });
        if (profile !== original.profile) await replaceFile(this.profileFile, profile);
        try {
            if (encrypted) await replaceFile(this.tokenFile, encrypted);
            if (body.clearToken) await fs.rm(this.tokenFile, { force: true });
        } catch (err) {
            if (profile !== original.profile) await replaceFile(this.profileFile, original.profile);
            throw err;
        }
        return this.view();
    }
}

async function waitForSession(pending, signal) {
    if (!signal) return pending;
    const abort = Promise.withResolvers();
    const cancel = () => abort.reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    try {
        return await Promise.race([pending, abort.promise]);
    } catch (error) {
        if (signal.aborted) void pending.then(resource => resource.close()).catch(() => {});
        throw error;
    } finally {
        signal.removeEventListener('abort', cancel);
    }
}

async function trackTaskPage(page) {
    const marker = randomUUID();
    const context = page.context();
    const candidates = new Set();
    // A Chrome extension can reattach to the same document with a new Playwright Page object.
    await prepareReportPage(page, marker);
    const added = candidate => candidates.add(candidate);
    context.on('page', added);
    return {
        async recover(previous, signal) {
            const url = previous.url();
            if (!url.startsWith(origin + '/')) return null;
            const deadline = Date.now() + 2500;
            while (Date.now() < deadline) {
                signal.throwIfAborted();
                for (const candidate of candidates) {
                    if (candidate.isClosed() || !candidate.url().startsWith(origin + '/')) continue;
                    const same = await candidate.evaluate(id => window.__wAssistantDocument === id, marker).catch(() => false);
                    if (same && !candidate.isClosed()) {
                        await registerReportScripts(candidate, marker);
                        if (await candidate.evaluate(id => window.__wAssistantDocument === id, marker).catch(() => false)) return candidate;
                    }
                }
                await delay(100, null, { signal });
            }
            return null;
        },
        dispose() {
            context.off('page', added);
            candidates.clear();
        }
    };
}

async function connect({ profile, token }, signal, chromium = require('playwright-core').chromium) {
    signal?.throwIfAborted();
    const endpoint = 'extension://chrome' + (profile === 'Default' ? '' : '/' + encodeURIComponent(profileName(profile)));
    const headers = {
        'x-playwright-extension-client-name': 'w-assistant',
        'x-playwright-extension-tab-group': 'false'
    };
    if (token) {
        headers['x-playwright-extension-token'] = token;
        headers['x-playwright-extension-close-tabs-on-disconnect'] = 'true';
    }
    let browser, page, doudian, closing, tracker;
    function close() {
        if (!closing) closing = (async () => {
            signal?.removeEventListener('abort', close);
            tracker?.dispose();
            await page?.close().catch(() => {});
            if (doudian && doudian !== page) await doudian.close().catch(() => {});
            await browser?.close().catch(() => {});
        })();
        return closing;
    }
    try {
        browser = await waitForSession(chromium.connectOverCDP(endpoint, {
            noDefaults: true, headers, timeout: token ? 20000 : 60000
        }), signal);
        signal?.throwIfAborted();
        const context = browser.contexts()[0];
        // The extension creates a blank tab for a fresh token session. Manual pairing can attach a user's tab.
        const blank = token && context.pages().find(candidate => candidate.url() === 'about:blank');
        page = blank || await waitForSession(context.newPage(), signal);
        signal?.throwIfAborted();
        signal?.addEventListener('abort', close, { once: true });
        return {
            get page() { return page; },
            close,
            async enter(progress) {
                doudian = page;
                page = await enterFromDoudian(doudian, signal, progress);
                tracker = await trackTaskPage(page);
                if (signal.aborted) tracker.dispose();
                signal.throwIfAborted();
            },
            async recover() {
                const replacement = await tracker.recover(page, signal);
                signal.throwIfAborted();
                if (!replacement) throw new ReportError('千川标签页已关闭或扩展连接已断开，请检查 Chrome 后继续');
                page = replacement;
            }
        };
    } catch (err) {
        await close();
        signal?.throwIfAborted();
        if (err.message?.includes('Extension not found')) throw new ReportError('此 Chrome 配置未安装 Playwright 扩展，请检查配置并安装扩展');
        throw new ReportError(token ? 'Chrome 扩展连接失败，请检查配置、扩展版本和 Token' : 'Chrome 扩展连接失败，请在扩展页允许连接');
    }
}

module.exports = { BrowserSettings, connect, trackTaskPage };
