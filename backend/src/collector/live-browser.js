const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const { win32: path } = require('node:path');
const { PLAYWRIGHT_EXTENSION_ID } = require('./playwright-extension');

const userscriptPath = '/douyin_sentinel.user.js';
const playwrightUrl = `https://chromewebstore.google.com/detail/playwright-extension/${PLAYWRIGHT_EXTENSION_ID}`;

const browsers = new Map([
    ['chrome', { name: 'Chrome', folder: 'Google\\Chrome\\Application', exe: 'chrome.exe', flag: '--new-window' }],
    ['edge', { name: 'Edge', folder: 'Microsoft\\Edge\\Application', exe: 'msedge.exe', flag: '--new-window' }],
    ['firefox', { name: 'Firefox', folder: 'Mozilla Firefox', exe: 'firefox.exe', flag: '-new-window' }]
]);

async function isInstalled(file, exe) {
    if (!/^[a-z]:[\\/][^:*?"<>|\x00-\x1f]+$/i.test(file) || path.basename(file).toLowerCase() !== exe) return false;
    return fs.stat(file).then(info => info.isFile(), () => false);
}

async function appPath(hive, view, exe) {
    const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
    const key = `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`;
    const output = await new Promise(resolve => {
        execFile(reg, ['query', key, '/ve', `/reg:${view}`], {
            encoding: 'buffer', windowsHide: true, timeout: 1500, shell: false
        }, (error, stdout) => resolve(error ? null : stdout));
    });
    if (!output) return '';
    // 简体中文 Windows 的 reg.exe 可能按本地代码页输出安装路径。
    let text = output.toString('utf8');
    if (text.includes('\uFFFD')) text = new TextDecoder('gbk').decode(output);
    const value = /\sREG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i.exec(text)?.[1].trim() || '';
    return value.replace(/^"(.+)"$/, '$1').replace(/%([^%]+)%/g, (match, name) => process.env[name] || match);
}

async function findBrowser({ folder, exe }) {
    const { ProgramFiles, ProgramW6432, LOCALAPPDATA } = process.env;
    const roots = new Set([ProgramFiles, ProgramW6432, process.env['ProgramFiles(x86)'], LOCALAPPDATA,
        LOCALAPPDATA && path.join(LOCALAPPDATA, 'Programs')]);
    for (const root of roots) {
        if (!root) continue;
        const file = path.join(root, folder, exe);
        if (await isInstalled(file, exe)) return file;
    }
    for (const hive of ['HKCU', 'HKLM']) {
        for (const view of [64, 32]) {
            const file = await appPath(hive, view, exe);
            if (await isInstalled(file, exe)) return file;
        }
    }
}

function selectBrowser(browser, action) {
    if (process.platform !== 'win32') throw new Error(`仅支持在 Windows 上${action}`);
    const selected = browsers.get(browser);
    if (!selected) throw new Error('请选择支持的浏览器');
    return selected;
}

async function openLiveBrowser(browser, roomId, token) {
    const selected = selectBrowser(browser, '打开直播浏览器');
    if (typeof roomId !== 'string' || (roomId !== '' && !/^[1-9]\d{0,29}$/.test(roomId))) {
        throw new Error('直播间 ID 无效');
    }
    if (typeof token !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(token)) {
        throw new Error('直播启动标识无效');
    }

    const page = roomId ? `/screen/live/shop?live_room_id=${roomId}` : '/shop/live-overview';
    const url = `https://compass.jinritemai.com${page}#w-assistant-live=${token}`;
    return launchBrowser(selected, url);
}

async function openInstallPage(browser, kind, listening) {
    const selected = selectBrowser(browser, '打开安装页面');
    if (kind === 'userscript') {
        const { address, port } = listening ?? {};
        if (!['127.0.0.1', '::1'].includes(address) || !Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error('本机总控地址无效');
        }
        const host = address === '::1' ? '[::1]' : address;
        return launchBrowser(selected, `http://${host}:${port}${userscriptPath}`);
    }
    if (kind === 'playwright' && (browser === 'chrome' || browser === 'edge')) {
        return launchBrowser(selected, playwrightUrl);
    }
    throw new Error('该浏览器不支持此安装项');
}

async function launchBrowser(selected, url) {
    const file = await findBrowser(selected).catch(() => null);
    if (!file) throw new Error(`未找到 ${selected.name}，请先安装`);
    try {
        const child = spawn(file, [selected.flag, url], { detached: true, stdio: 'ignore', shell: false });
        await new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('spawn', resolve);
        });
        child.unref();
    } catch {
        throw new Error(`无法启动 ${selected.name}，请检查浏览器安装`);
    }
}

async function chromeExecutable() {
    const file = await findBrowser(selectBrowser('chrome', '启动 Chrome')).catch(() => null);
    if (!file) throw new Error('未找到 Google Chrome，请先安装');
    return file;
}

module.exports = { chromeExecutable, openLiveBrowser, openInstallPage, userscriptPath };
