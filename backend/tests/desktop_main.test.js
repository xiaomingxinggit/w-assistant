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
            if (module === 'electron') return { app, Menu };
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
    assert.equal(server.browserCollection, true);
});
