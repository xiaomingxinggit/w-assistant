const { shops } = require('../collector/qianchuan-browser/shop');

function registerBrowserBridge(ipcMain, browser, getWindow, getOrigin) {
    function handle(name, action) {
        ipcMain.handle('browser:' + name, (event, data) => {
            const win = getWindow();
            const sender = win && !win.isDestroyed() && win.webContents;
            const frame = sender && !sender.isDestroyed() && sender.mainFrame;
            const url = frame && URL.canParse(frame.url) && new URL(frame.url);
            if (!url || sender !== event.sender || frame !== event.senderFrame || url.origin !== getOrigin() ||
                !['/', '/index.html'].includes(url.pathname)) throw new Error('只允许本机总控使用内置浏览器。');
            return action(win, data);
        });
    }
    handle('state', () => ({ ...browser.state(), shops }));
    handle('command', (_, request) => browser.command(request));
    handle('place', (win, bounds) => browser.place(win, bounds));
}

module.exports = { registerBrowserBridge };
