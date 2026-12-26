const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');

async function check(directory) {
    const { app, session, BrowserWindow } = require('electron');
    app.setPath('userData', directory);
    app.on('window-all-closed', () => {});
    await app.whenReady();
    const root = path.resolve(process.env.WA_TEST_ASAR || path.join(__dirname, '..'), 'src');
    const renderer = path.join(root, 'presentation');
    const { CollectorServer } = require(path.join(root, 'collector/server'));
    const { EmbeddedBrowser } = require(path.join(renderer, 'browser'));
    const { registerBrowserBridge } = require(path.join(renderer, 'browser-bridge'));
    const { shops } = require(path.join(root, 'collector/qianchuan-browser/shop'));
    const win = new BrowserWindow({ show: false, width: 1280, height: 850, webPreferences: {
        preload: path.join(renderer, 'preload.js'), contextIsolation: true, nodeIntegration: false
    } });
    const browser = new EmbeddedBrowser({ directory: path.join(directory, 'sites'), shops,
        notify: reveal => win.webContents.send('browser:change', reveal) });
    for (const shop of shops) {
        browser.session(shop).protocol.handle('https', () => new Response('<title>测试店铺</title><p>登录</p>',
            { headers: { 'Content-Type': 'text/html;charset=utf-8' } }));
    }
    session.defaultSession.webRequest.onBeforeRequest(({ url }, done) => done({
        cancel: !url.startsWith('http://127.0.0.1:') && !url.startsWith('data:')
    }));
    const server = new CollectorServer({ port: 0, dataDir: directory, settingsDir: directory, browserCollection: { embedded: browser } });
    const port = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info.port)));
    const origin = 'http://127.0.0.1:' + port;
    require('electron').ipcMain.handle('updates:state', () => ({ phase: 'idle', available: false }));
    registerBrowserBridge(require('electron').ipcMain, browser, () => win, () => origin);
    const run = source => win.webContents.executeJavaScript(source);
    async function until(predicate) {
        const deadline = Date.now() + 5500;
        while (Date.now() < deadline) {
            if (await predicate()) return;
            await wait(40);
        }
        assert.fail(String(predicate));
    }
    try {
        await win.loadURL(origin + '/#browser');
        await until(() => run('document.querySelectorAll("#shopCards article").length === 3'));
        assert.equal(await run('document.getElementById("browserPanel").hidden'), false);
        assert.equal(await run('document.getElementById("playwrightCategory").hidden'), true);
        assert.equal(await run('document.body.innerText.includes("Chrome")'), false);
        const capture = async name => {
            if (process.env.WA_BROWSER_SCREENSHOTS) {
                await wait(300);
                const frame = await win.webContents.capturePage();
                fs.writeFileSync(path.join(require('node:os').tmpdir(), name + '.png'), frame.toPNG());
            }
        };
        await capture('wa-browser-home');
        await run('document.querySelector("#shopCards button[data-site=shop]").click()');
        await until(() => win.contentView.children.length === 1 && browser.state().tabs[0].title === '测试店铺');
        await run('document.querySelector("#openSettings").click()');
        await until(() => win.contentView.children.length === 0);
        let destination;
        win.webContents.setWindowOpenHandler(({ url }) => {
            destination = url;
            return { action: 'deny' };
        });
        await until(() => run('!document.querySelector("#feishuManual").disabled'));
        await run('document.querySelector("#feishuManual").click(); document.querySelector("#feishuAppId").value="cli_test";' +
            'document.querySelector("#feishuSettingsFields a").click()');
        await until(() => destination === 'https://open.feishu.cn/app');
        assert.equal(await run('document.querySelector("#settingsDialog").open'), false);
        await until(() => win.contentView.children.length === 1);
        await run('document.querySelector("#browserReturn").click()');
        await until(() => win.contentView.children.length === 0);
        assert.equal(await run('document.querySelector("#feishuAppId").value'), 'cli_test');
        await run('document.querySelector("#settingsDialog").close()');
        await until(() => win.contentView.children.length === 1);
        await run('document.querySelector("#liveTab").click()');
        await until(() => win.contentView.children.length === 0);
        await run('document.querySelector("#splitBrowser").click()');
        await until(() => win.contentView.children.length === 1);
        assert.equal(await run('document.querySelector("#livePanel").hidden'), false);
        const first = win.contentView.children[0].getBounds();
        assert.ok(first.x >= 660 && first.width > 360, JSON.stringify(first));
        await run('document.querySelector("#browserDivider").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft"}))');
        await until(() => win.contentView.children[0]?.getBounds().width > first.width);
        await capture('wa-browser-split');
        await run('document.querySelector("#qianchuanTab").click()');
        assert.equal(await run('document.querySelector("#browserPanel").hidden'), false);
        await run('document.querySelector("#autoReveal").click()');
        await until(() => browser.state().autoReveal === false);
        await run('document.querySelector("#splitBrowser").click()');
        await until(() => win.contentView.children.length === 0);
        const task = await browser.open(shops[1], new AbortController().signal);
        await task.page.goto('https://compass.jinritemai.com/');
        task.show(task.page);
        await until(() => run('document.querySelector("#browserTab").textContent.includes("待验证")'));
        assert.equal(win.contentView.children.length, 0);
        await run('document.querySelector("#browserTab").click();document.querySelector("#autoReveal").click()');
        await until(() => browser.state().autoReveal);
        task.resume();
        await run('document.querySelector("#liveTab").click()');
        await until(() => win.contentView.children.length === 0);
        task.show(task.page);
        await until(() => win.contentView.children.length === 1 && browser.state().tabs.some(t => t.waiting));
        await until(() => run('!document.querySelector("#browserPanel").hidden && document.querySelector("#browserPanel").innerText.includes("待验证")'));
        await capture('wa-browser-working');
        task.resume();
        await task.close();
        win.webContents.send('browser:new-tab');
        await until(() => run('document.activeElement.id === "browserAddress" && !document.activeElement.value'));
        await run('document.querySelector("#browserOverview").click()');
        await until(() => win.contentView.children.length === 0);
        assert.equal(browser.state().tabs.length, 1);
    } finally {
        await new Promise(resolve => server.stop(resolve));
        await browser.close();
        win.destroy();
    }
}

if (process.versions.electron) {
    const { app } = require('electron');
    check(process.argv.at(-1)).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
} else {
    const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wa-browser-ui-'));
    const env = { ...process.env, APPDATA: directory, LOCALAPPDATA: directory };
    delete env.ELECTRON_RUN_AS_NODE;
    try {
        const child = require('node:child_process').spawnSync(require('electron'), [__filename, directory],
            { windowsHide: true, stdio: 'inherit', timeout: 40000, env });
        assert.equal(child.status, 0, child.error?.message);
        console.log('内置浏览器设置、入口、采集接管与窗口切换通过');
    } finally {
        fs.rmSync(directory, { force: true, recursive: true, maxRetries: 5 });
    }
}
