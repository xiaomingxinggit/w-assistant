const fs = require('node:fs');
const path = require('node:path');
const { UpdateManager } = require('./portable-update');
const { launchUpdate } = require('./update-install');

function registerDesktopUpdates({ electron, origin, mode, icon, getWindow, fetch, reserve, quit, launch = launchUpdate, skipStartup }) {
    const { app, ipcMain, Tray, dialog } = electron;
    const root = path.join(app.getPath('userData'), 'updates');
    const disabled = path.join(root, 'auto-check-disabled');
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let autoCheck = !fs.existsSync(disabled);
    let confirming = false;
    let announced;
    let tray;
    let startup;
    let hourly;

    function trustedWindow(event) {
        const win = getWindow();
        if (signal.aborted || !win || win.isDestroyed() || win.webContents.isDestroyed()) return;
        const frame = win.webContents.mainFrame;
        if (!frame || (event && (event.sender !== win.webContents || event.senderFrame !== frame))) return;
        if (!URL.canParse(frame.url)) return;
        const page = new URL(frame.url);
        if (page.origin === origin && ['/', '/index.html'].includes(page.pathname)) return win;
    }

    const current = app.isPackaged ? app.getVersion() : require('../../package.json').version;
    const manager = new UpdateManager({ root, mode, current, fetch, notify });
    const state = () => ({ ...manager.state, autoCheck });

    function notify() {
        trustedWindow()?.webContents.send('updates:change', state());
        const { phase, version } = manager.state;
        if (phase !== 'available' || !version || announced === version || !tray) return;
        announced = version;
        try {
            tray.displayBalloon({ title: 'w-小助手 有新版本 ' + version, content: '点击查看更新' });
        } catch (error) {
            console.warn('更新通知不可用', error.message);
        }
    }

    function setAutoCheck(value) {
        if (!mode || typeof value !== 'boolean') throw new TypeError('自动检查设置无效');
        if (value === autoCheck) return;
        if (value) fs.rmSync(disabled, { force: true });
        else {
            fs.mkdirSync(root, { recursive: true });
            fs.writeFileSync(disabled, '', { flag: 'wx' });
        }
        autoCheck = value;
        notify();
    }

    function check() {
        if (!confirming && !signal.aborted) return manager.check();
    }

    async function install(event) {
        if (confirming || manager.state.phase !== 'ready') return;
        confirming = true;
        try {
            const { response } = await dialog.showMessageBox(getWindow(), {
                type: 'question', title: '软件更新', message: '更新到 w-小助手 ' + manager.state.version + '？',
                detail: '软件将退出并重新打开。已保存的配置和历史数据会保留，请先保存当前工作。',
                buttons: ['重启并更新', '取消'], defaultId: 1, cancelId: 1, noLink: true, signal
            });
            if (response !== 0 || !trustedWindow(event)) return;
            await manager.install(async (...args) => {
                const release = reserve();
                try {
                    await launch(...args);
                } catch (error) {
                    release();
                    throw error;
                }
                quit();
            });
        } finally {
            confirming = false;
        }
    }

    const actions = {
        state: () => {},
        check,
        download: () => !confirming && manager.download(),
        install,
        'auto-check': (_, value) => setAutoCheck(value)
    };
    for (const [key, action] of Object.entries(actions)) {
        ipcMain.handle('updates:' + key, async (event, value) => {
            if (!trustedWindow(event)) throw new Error('当前页面无权操作软件更新');
            await action(event, value);
            return state();
        });
    }

    function show(openPanel) {
        const win = trustedWindow();
        if (!win) return;
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        if (openPanel) win.webContents.send('updates:open');
    }

    if (mode) {
        try {
            tray = new Tray(icon);
            tray.setToolTip('w-小助手');
            tray.on('click', () => show(false));
            tray.on('balloon-click', () => show(true));
        } catch (error) {
            console.warn('系统托盘不可用', error.message);
        }
        void manager.prune();
        const scheduled = () => { if (autoCheck) void check(); };
        if (!skipStartup) startup = setTimeout(scheduled, 5000);
        hourly = setInterval(scheduled, 60 * 60 * 1000);
    }

    return {
        open() { show(true); return check(); },
        installing: () => !signal.aborted && manager.state.phase === 'installing',
        stop() {
            if (signal.aborted) return;
            lifetime.abort();
            clearTimeout(startup);
            clearInterval(hourly);
            manager.stop();
            tray?.destroy();
            for (const key of Object.keys(actions)) ipcMain.removeHandler('updates:' + key);
        }
    };
}

module.exports = { registerDesktopUpdates };
