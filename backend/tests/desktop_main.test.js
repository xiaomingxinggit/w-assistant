const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const vm = require('node:vm');

const main = path.resolve(__dirname, '../src/presentation/main.js');
const requireFromMain = createRequire(main);

async function startDesktop() {
    const desktop = {};
    const app = {
        requestSingleInstanceLock: () => true,
        whenReady: () => Promise.resolve(),
        getPath: () => 'desktop-profile',
        on() {}
    };
    const Menu = {
        buildFromTemplate: template => template,
        setApplicationMenu(menu) { desktop.menu = menu; }
    };
    class CollectorServer {
        constructor(options) { this.options = options; }
        start() { desktop.server = this.options; }
    }
    vm.runInNewContext(fs.readFileSync(main, 'utf8'), {
        __dirname: path.dirname(main),
        process: { platform: 'win32', arch: 'x64', env: {} },
        require(module) {
            if (module === 'electron') return { app, Menu, ipcMain: { handle() {} } };
            if (module === './browser') return { EmbeddedBrowser: class {
                constructor(options) { this.options = options; }
            } };
            if (module === '../collector/server') return { CollectorServer };
            return requireFromMain(module);
        }
    }, { filename: main });
    await new Promise(resolve => setImmediate(resolve));
    return desktop;
}

test('Windows menu retains Help and update checks without a duplicate Settings entry', async () => {
    const { menu } = await startDesktop();
    assert.equal(menu.some(item => item.label === '设置'), false);
    const help = menu.find(item => item.role === 'help');
    const update = help.submenu.find(item => item.label === '检测更新');
    assert.equal(typeof update.click, 'function');
});

test('desktop enables browser collection on the local loopback server', async () => {
    const { server } = await startDesktop();
    assert.equal(server.host, '127.0.0.1');
    assert.deepEqual(server.browserCollection.embedded.options.shops, ['chikoku鞋类旗舰店', 'chikoku女鞋旗舰店', 'chikoku官方旗舰店']);
});

test('免安装更新仅在服务和主窗口就绪后确认，交接期间拦截关闭，退出时释放更新器', async () => {
    const { EventEmitter } = require('node:events');
    const loaded = Promise.withResolvers();
    const events = [];
    const env = { W_ASSISTANT_UPDATE_ACK: 'abc', PORT: '0' };
    let window, menu, integration;
    let installing = false;
    const app = Object.assign(new EventEmitter(), {
        isPackaged: true, requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(),
        getPath: () => 'desktop-profile', setAppUserModelId() {}, quit() { events.push('quit'); }
    });
    class BrowserWindow extends EventEmitter {
        constructor(options) {
            super();
            window = this;
            this.options = options;
            this.webContents = { setWindowOpenHandler() {}, on() {} };
        }
        loadURL(url) { events.push(url); return loaded.promise; }
    }
    class CollectorServer {
        start(ready) {
            events.push(env.W_ASSISTANT_UPDATE_ACK);
            ready(null, { port: 37500 });
        }
        stop(done) { events.push('close server'); done(); }
        reserveUpdate() { return 'reservation'; }
    }
    vm.runInNewContext(fs.readFileSync(main, 'utf8'), {
        __dirname: path.dirname(main), process: { platform: 'win32', arch: 'x64', env }, URL, console,
        require(id) {
            if (id === './browser') return { EmbeddedBrowser: class {
                async close() { events.push('close browser'); }
            } };
            if (id === 'electron') return { app, BrowserWindow, ipcMain: { handle() {} }, Menu: {
                buildFromTemplate(t) { return t; }, setApplicationMenu(t) { menu = t; }
            } };
            if (id === '../collector/server') return { CollectorServer };
            if (id === './update-install') return {
                detectInstallation: () => 'portable',
                async acknowledgeUpdate(token) { events.push(token); return true; }
            };
            if (id === './desktop-updates') return {
                registerDesktopUpdates(options) {
                    integration = options;
                    return {
                        installing: () => installing, open: () => events.push('check'), stop: () => events.push('stop')
                    };
                }
            };
            return requireFromMain(id);
        }
    }, { filename: main });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, [undefined, 'http://127.0.0.1:37500']);
    assert.equal(integration.mode, 'portable');
    assert.equal(integration.reserve(), 'reservation');
    assert.equal(integration.getWindow(), window);
    assert.ok(window.options.icon.endsWith('app.ico'));
    loaded.resolve();
    await new Promise(resolve => setImmediate(resolve));
    menu.find(item => item.role === 'help').submenu[0].click();
    assert.deepEqual(events.slice(2), ['abc', 'check']);
    installing = true;
    const cancel = { preventDefault: () => events.push('blocked') };
    window.emit('close', cancel);
    app.emit('before-quit', cancel);
    assert.deepEqual(events.slice(4), ['blocked', 'blocked']);
    integration.quit();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events.slice(6), ['stop', 'close server', 'close browser', 'quit']);
});
