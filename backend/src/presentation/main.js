/**
 * Electron 主进程 (Main Process)
 * 职责：
 * 1. 启动内嵌的数据采集接收服务 (CollectorServer)
 * 2. 创建并管理 Windows 桌面大屏窗口
 * 3. 管理系统托盘与生命周期
 */

const { app, BrowserWindow, Menu, shell, net, dialog } = require('electron');
const path = require('path');
const { CollectorServer } = require('../collector/server');
const { createPortableFetch } = require('./portable-fetch');
const { releasesPageUrl, startPortableUpdate } = require('./portable-update');

let mainWindow = null;
let collectorServer = null;
let portableUpdates = null;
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
    portableUpdates?.stop();
    if (collectorServer) collectorServer.stop(() => app.quit());
    else app.quit();
}

function startupError(error) {
    console.error('[Electron Main] 启动失败:', error);
    dialog.showErrorBox('w-assistant 启动失败', error.message);
    app.exit(1);
}

function showUpdateMessage(options) {
    return mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options);
}

async function confirmUpdateRestart(version, signal) {
    const result = await showUpdateMessage({
        type: 'question',
        title: '更新已就绪',
        message: `新版 v${version} 已下载，是否重启更新？`,
        buttons: ['重启更新', '下次启动再提醒'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        signal
    });
    return result.response === 0;
}

async function checkForUpdates(item) {
    item.enabled = false;
    try {
        const result = portableUpdates ? await portableUpdates.checkForUpdates() : { status: 'unsupported' };
        if (quitting) return;

        const messages = {
            'up-to-date': { message: '暂无可用更新', detail: `当前版本 v${result.version}。` },
            busy: { message: '正在检测或下载更新，请稍候。' },
            unsupported: { message: '此副本无法原地更新', detail: '请下载 Windows x64 便携版。' },
            unavailable: { message: result.version ? `v${result.version} 暂无可验证的便携版` : '暂未找到可用的正式发布' },
            error: { message: '更新检测失败', detail: result.error }
        };
        const message = messages[result.status];
        if (!message) return;
        const showRelease = ['unsupported', 'unavailable', 'error'].includes(result.status);
        const { response } = await showUpdateMessage({
            type: result.status === 'error' ? 'warning' : 'info',
            title: '检测更新',
            ...message,
            buttons: showRelease ? ['确定', '查看 GitHub 发布页'] : ['确定'],
            defaultId: 0,
            cancelId: 0,
            noLink: true
        });
        if (showRelease && response === 1) await shell.openExternal(releasesPageUrl);
    } catch (error) {
        console.warn('[EXE 更新菜单]', error.message);
    } finally {
        item.enabled = true;
    }
}

function installApplicationMenu() {
    const template = [
        { role: 'fileMenu' },
        { role: 'editMenu' },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
        { label: '设置', submenu: [{
            label: '系统设置…',
            accelerator: 'CommandOrControl+,',
            click: () => {
                if (!mainWindow || mainWindow.isDestroyed()) return;
                const contents = mainWindow.webContents;
                const open = () => contents.send('settings:open');
                if (contents.isLoadingMainFrame()) contents.once('did-stop-loading', open);
                else open();
            }
        }] },
        { role: 'help', submenu: [{ label: '检测更新', click: checkForUpdates }] }
    ];
    if (process.platform === 'darwin') template.unshift({ role: 'appMenu' });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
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
        startBackendServer((error) => {
            if (error) {
                startupError(error);
                return;
            }
            createWindow();
        });

        const portableExe = process.env.PORTABLE_EXECUTABLE_FILE;
        if (app.isPackaged && process.platform === 'win32' && process.arch === 'x64' && portableExe) {
            portableUpdates = startPortableUpdate({
                target: portableExe,
                getVersion: () => app.getVersion(),
                confirmRestart: confirmUpdateRestart,
                quit: stopBackendAndQuit,
                fetch: createPortableFetch(net)
            });
            app.once('before-quit', portableUpdates.stop);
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
