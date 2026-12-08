/**
 * Electron 主进程 (Main Process)
 * 职责：
 * 1. 启动内嵌的数据采集接收服务 (CollectorServer)
 * 2. 创建并管理 Windows 桌面大屏窗口
 * 3. 管理系统托盘与生命周期
 */

const { app, BrowserWindow, Menu, Tray, shell, net, dialog } = require('electron');
const path = require('path');
const { CollectorServer } = require('../collector/server');
const { startPortableUpdate } = require('./portable-update');

let mainWindow = null;
let tray = null;
let collectorServer = null;
let stopUpdates = null;
let quitting = false;

const PORT = parseInt(process.env.PORT || '28888', 10);
const HOST = '127.0.0.1';

function startBackendServer(callback) {
    collectorServer = new CollectorServer({
        port: PORT,
        host: HOST,
        dataDir: path.join(app.getPath('userData'), 'data')
    });
    collectorServer.start(callback);
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 1024,
        minHeight: 700,
        title: 'w-小助手后台',
        backgroundColor: '#0b0f19',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true
        }
    });

    // 载入本地总控大屏页面
    mainWindow.loadURL(`http://${HOST}:${PORT}`);

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        shell.openExternal(url);
        return { action: 'deny' };
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

function stopBackendAndQuit() {
    if (quitting) return;
    quitting = true;
    stopUpdates?.();
    if (collectorServer) collectorServer.stop(() => app.quit());
    else app.quit();
}

function startupError(error) {
    console.error('[Electron Main] 启动失败:', error);
    dialog.showErrorBox('w-assistant 启动失败', error.message);
    app.exit(1);
}

async function confirmUpdateRestart(version, signal) {
    const options = {
        type: 'question',
        title: '更新已就绪',
        message: `新版 v${version} 已下载，是否重启更新？`,
        buttons: ['重启更新', '下次启动再提醒'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        signal
    };
    const result = mainWindow
        ? await dialog.showMessageBox(mainWindow, options)
        : await dialog.showMessageBox(options);
    return result.response === 0;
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
        startBackendServer((error) => {
            if (error) {
                startupError(error);
                return;
            }
            createWindow();
        });

        const portableExe = process.env.PORTABLE_EXECUTABLE_FILE;
        if (app.isPackaged && process.platform === 'win32' && process.arch === 'x64' && portableExe) {
            stopUpdates = startPortableUpdate({
                target: portableExe,
                getVersion: () => app.getVersion(),
                confirmRestart: confirmUpdateRestart,
                quit: stopBackendAndQuit,
                fetch: (url, options) => net.fetch(url, options)
            });
            app.once('before-quit', stopUpdates);
        }

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            }
        });
    }).catch(startupError);
}

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') stopBackendAndQuit();
});

try {
    startDesktop();
} catch (error) {
    startupError(error);
}
