const updateToken = process.env.W_ASSISTANT_UPDATE_ACK;
const skipStartup = process.env.W_ASSISTANT_SKIP_UPDATE_ONCE === '1';
delete process.env.W_ASSISTANT_UPDATE_ACK;
delete process.env.W_ASSISTANT_SKIP_UPDATE_ONCE;

const electron = require('electron');
const { app, BrowserWindow, Menu, ipcMain, net, dialog } = electron;
const { EmbeddedBrowser } = require('./browser');
const { registerBrowserBridge } = require('./browser-bridge');
const { shops } = require('../collector/qianchuan-browser/shop');
const path = require('path');
const { CollectorServer } = require('../collector/server');
const { createPortableFetch } = require('./portable-fetch');
const { registerDesktopUpdates } = require('./desktop-updates');
const { detectInstallation, acknowledgeUpdate } = require('./update-install');

let mainWindow = null;
let collectorServer = null;
let browser;
let updates = null;
let origin;
let quitting = false;

const PORT = parseInt(process.env.PORT || '28888', 10);
const HOST = '127.0.0.1';
const icon = path.join(__dirname, 'renderer/app.ico');

function startBackendServer(callback) {
    browser = new EmbeddedBrowser({
        directory: path.join(app.getPath('userData'), 'shop-browser'), shops,
        notify: reveal => {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            mainWindow.webContents.send('browser:change', reveal);
            if (reveal && !mainWindow.isFocused()) mainWindow.flashFrame(true);
        },
        onAddressFocus: () => mainWindow?.webContents.send('browser:address'),
        onNewTab: () => mainWindow?.webContents.send('browser:new-tab')
    });
    registerBrowserBridge(ipcMain, browser, () => mainWindow, () => origin);
    collectorServer = new CollectorServer({
        port: PORT,
        host: HOST,
        browserCollection: { embedded: browser },
        dataDir: path.join(app.getPath('userData'), 'data')
    });
    collectorServer.start(callback);
}

async function createWindow() {
    const win = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 1024,
        minHeight: 700,
        title: 'w-小助手后台',
        icon,
        backgroundColor: '#0b0f19',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true
        }
    });
    mainWindow = win;
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https:\/\//i.test(url)) {
            try {
                browser.command({ type: 'navigate', url });
                win.webContents.send('browser:change', true);
            } catch {
                dialog.showErrorBox('无法打开网页', '请检查链接是否为有效的 HTTPS 网址。');
            }
        }
        return { action: 'deny' };
    });
    win.webContents.on('did-start-navigation', (_event, _url, sameDocument, mainFrame) => {
        if (mainFrame && !sameDocument) browser.place(win, null);
    });
    win.on('focus', () => win.flashFrame(false));
    win.webContents.on('will-navigate', (event, url) => {
        if (!URL.canParse(url) || new URL(url).origin !== origin) event.preventDefault();
    });
    win.on('close', event => {
        if (!quitting && updates?.installing()) return event.preventDefault();
        browser.place(win, null);
    });
    win.on('closed', () => {
        mainWindow = null;
        if (process.platform !== 'darwin') stopBackendAndQuit();
    });
    await win.loadURL(origin);
}

function stopBackendAndQuit() {
    if (quitting) return;
    quitting = true;
    updates?.stop();
    const finish = async () => {
        try { await browser?.close(); }
        finally { app.quit(); }
    };
    if (collectorServer) collectorServer.stop(finish);
    else void finish();
}

function startupError(error) {
    if (quitting) return;
    console.error('[Electron Main] 启动失败:', error);
    dialog.showErrorBox('w-assistant 启动失败', error.message.replace(/\u00b7/g, ' '));
    app.exit(1);
}

function installApplicationMenu() {
    const template = [
        { role: 'fileMenu' },
        { role: 'editMenu' },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
        { role: 'help', submenu: [{ label: '检测更新', click: () => updates?.open() }] }
    ];
    if (process.platform === 'darwin') template.unshift({ role: 'appMenu' });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function openDesktop(address) {
    origin = `http://${HOST}:${address.port}`;
    const mode = app.isPackaged ? detectInstallation() : undefined;
    if (mode) app.setAppUserModelId('com.livestreaming.monitoring');
    updates = registerDesktopUpdates({
        electron, origin, mode, icon, skipStartup, getWindow: () => mainWindow,
        fetch: createPortableFetch(net), reserve: () => collectorServer.reserveUpdate(), quit: stopBackendAndQuit
    });
    await createWindow();
    // 解压时包装器已经启动，只有本地服务和主窗口都就绪才允许删除旧包。
    if (mode === 'portable' && updateToken && !quitting && mainWindow && !await acknowledgeUpdate(updateToken)) {
        console.warn('无法确认新版已启动，旧版备份将保留。');
    }
}

function startDesktop() {
    if (!app.requestSingleInstanceLock()) {
        app.quit();
        return;
    }

    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });

    app.whenReady().then(() => {
        installApplicationMenu();
        startBackendServer((error, address) => {
            if (error) return startupError(error);
            if (!quitting) openDesktop(address).catch(startupError);
        });
        app.on('activate', () => {
            if (origin && !quitting && BrowserWindow.getAllWindows().length === 0) {
                createWindow().catch(startupError);
            }
        });
    }).catch(startupError);
}

app.on('before-quit', event => {
    if (quitting || !collectorServer) return;
    event.preventDefault();
    if (!updates?.installing()) stopBackendAndQuit();
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') stopBackendAndQuit();
});

try {
    startDesktop();
} catch (error) {
    startupError(error);
}
