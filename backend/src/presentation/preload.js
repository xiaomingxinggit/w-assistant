/**
 * Electron 预加载脚本 (Preload Script)
 * 安全桥接 Electron 主进程 API 与渲染页面
 */

const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, listener) {
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('electronAPI', {
    platform: process.platform,
    version: process.versions.electron,
    openExternal: (url) => ipcRenderer.send('open-external', url),
    minimizeWindow: () => ipcRenderer.send('window-minimize'),
    maximizeWindow: () => ipcRenderer.send('window-maximize'),
    closeWindow: () => ipcRenderer.send('window-close'),
    browser: {
        state: () => ipcRenderer.invoke('browser:state'),
        command: request => ipcRenderer.invoke('browser:command', request),
        place: bounds => ipcRenderer.invoke('browser:place', bounds),
        onChange: callback => listen('browser:change', (_, reveal) => callback(reveal)),
        onAddressFocus: callback => listen('browser:address', () => callback()),
        onNewTab: callback => listen('browser:new-tab', () => callback())
    },
    updates: {
        state: () => ipcRenderer.invoke('updates:state'),
        check: () => ipcRenderer.invoke('updates:check'),
        download: () => ipcRenderer.invoke('updates:download'),
        install: () => ipcRenderer.invoke('updates:install'),
        setAutoCheck: value => ipcRenderer.invoke('updates:auto-check', value),
        onChange: callback => listen('updates:change', (_, state) => callback(state)),
        onOpen: callback => listen('updates:open', () => callback())
    }
});
