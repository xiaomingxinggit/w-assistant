const updateToken = process.env.W_ASSISTANT_UPDATE_ACK;
const skipStartup = process.env.W_ASSISTANT_SKIP_UPDATE_ONCE === '1';
delete process.env.W_ASSISTANT_UPDATE_ACK;
delete process.env.W_ASSISTANT_SKIP_UPDATE_ONCE;

const electron = require('electron');
const { app, BrowserWindow, Menu, shell, net, dialog } = electron;
const path = require('path');
const { CollectorServer } = require('../collector/server');
const { createPortableFetch } = require('./portable-fetch');
const { registerDesktopUpdates } = require('./desktop-updates');
const { detectInstallation, acknowledgeUpdate } = require('./update-install');

let mainWindow = null;
let collectorServer = null;
let updates = null;
let origin;
let quitting = false;

const PORT = parseInt(process.env.PORT || '28888', 10);
const HOST = '127.0.0.1';
const icon = path.join(__dirname, 'renderer/app.ico');

function startBackendServer(callback) {
    collectorServer = new CollectorServer({
        port: PORT,
        host: HOST,
        browserCollection: true,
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
        if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
        return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
        if (!URL.canParse(url) || new URL(url).origin !== origin) event.preventDefault();
    });
    win.on('close', event => {
        if (!quitting && updates?.installing()) event.preventDefault();
    });
    win.on('closed', () => {
        mainWindow = null;
    });
    await win.loadURL(origin);
}

function stopBackendAndQuit() {
    if (quitting) return;
    quitting = true;
    updates?.stop();
    if (collectorServer) collectorServer.stop(() => app.quit());
    else app.quit();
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
