const assert = require('node:assert/strict');
const path = require('node:path');
const { once } = require('node:events');
const fs = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');
const load = require('node:module').createRequire(path.resolve(process.env.WA_TEST_ASAR || path.join(__dirname, '..'), 'package.json'));

async function until(predicate) {
    const end = Date.now() + 7000;
    while (Date.now() < end) {
        if (await predicate()) return;
        await wait(25);
    }
    assert.fail('内置页面状态未及时更新');
}

async function checkPointer(task, page) {
    const { installPointer, pointAt } = load('./src/collector/automation-pointer');
    await page.evaluate(installPointer);
    await page.evaluate(() => {
        document.body.insertAdjacentHTML('beforeend', '<button id="target" style="position:fixed;left:100px;top:50px;' +
            'width:140px;height:40px">查看数据</button>');
        window.clicked = 0;
        document.querySelector('#target').onclick = () => window.clicked++;
    });
    const pointer = page.locator('[data-task-pointer]');
    await page.mouse.move(110, 60);
    await pointer.waitFor({ state: 'attached', timeout: 1800 });
    assert.equal(await page.locator('[data-compass-pointer]').count(), 0);
    assert.deepEqual(await pointer.evaluate(host => [Math.round(host.getBoundingClientRect().left), Math.round(host.getBoundingClientRect().top),
        getComputedStyle(host).pointerEvents, host.getAttribute('aria-hidden'), document.elementFromPoint(110, 60).id,
        host.shadowRoot.querySelector('path').getAttribute('fill')]), [110, 60, 'none', 'true', 'target', '#163bda']);
    await page.mouse.click(130, 72);
    await page.mouse.move(190, 90);
    assert.deepEqual(await pointer.evaluate(host => [Math.round(host.getBoundingClientRect().left), Math.round(host.getBoundingClientRect().top),
        host.shadowRoot.querySelector('[data-ripple]')?.style.left, window.clicked]), [190, 90, '114px', 1]);
    const control = page.locator('#target');
    await pointAt(page, control);
    await control.evaluate(node => {
        window[Symbol.for('w-assistant.pointer')]?.press();
        node.click();
    });
    assert.deepEqual(await pointer.evaluate(host => [Math.round(host.getBoundingClientRect().left), Math.round(host.getBoundingClientRect().top),
        Math.round(parseFloat(host.shadowRoot.querySelector('[data-ripple]')?.style.left)), window.clicked]), [170, 70, 154, 2]);
    task.show(page);
    await pointer.waitFor({ state: 'detached', timeout: 1000 });
    await page.mouse.move(120, 80);
    assert.equal(await pointer.count(), 0);
    task.resume();
    const original = page.url();
    await page.goto('https://qianchuan.jinritemai.com/login');
    await page.mouse.move(110, 60);
    assert.equal(await pointer.count(), 0);
    await page.goto(original);
    assert.equal(await pointer.count(), 0);
}

async function exercise(directory, restart) {
    const { BrowserWindow, webContents, session } = require('electron');
    const { EmbeddedBrowser } = load('./src/presentation/browser');
    const shops = ['甲店', '乙店', '丙店'];
    const revealed = [], shortcuts = [];
    const hub = new EmbeddedBrowser({ directory, shops, notify: reveal => { if (reveal) revealed.push(hub.state().active); },
        onNewTab: () => shortcuts.push('new'), onAddressFocus: () => shortcuts.push('address') });
    const archive = path.join(directory, 'overlay-samples.jsonl');
    const samples = () => fs.existsSync(archive) ? fs.readFileSync(archive, 'utf8').trim().split('\n').map(JSON.parse) : [];
    const shell = new BrowserWindow({ show: false, width: 1100, height: 800 });
    const url = 'https://fxg.jinritemai.com/home';
    const store = hub.session(shops[0]);
    assert.throws(() => hub.session('../unknown'));
    const profiles = [...shops, 'shared', 'slot-1', 'slot-2', 'slot-3'];
    assert.equal(new Set(profiles.map(name => hub.session(name))).size, profiles.length);
    for (const profile of profiles) {
        hub.session(profile).protocol.handle('https', req => new Response(
            '<!doctype html><title>' + profile + '</title><a target="_blank" rel="opener" href="https://qianchuan.jinritemai.com/home?aavid=42">进入</a>' +
            '<p>' + new URL(req.url).hostname + '</p>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
    }
    if (restart) {
        assert.equal((await store.cookies.get({ url, name: 'login' }))[0]?.value, 'synthetic');
    } else {
        await store.cookies.set({ url, name: 'login', value: 'synthetic', expirationDate: Date.now() / 1000 + 3600 });
    }
    for (const name of profiles.slice(1)) assert.equal((await hub.session(name).cookies.get({ url })).length, 0);
    if (!restart) {
        const open = { type: 'open', profile: shops[0], site: 'shop' };
        const id = hub.command(open).active;
        assert.equal(hub.command(open).active, id);
        const manual = webContents.fromId(id);
        await until(() => manual.getTitle() === shops[0]);
        assert.equal(await manual.executeJavaScript('typeof require'), 'undefined');
        assert.equal(await manual.executeJavaScript('typeof process'), 'undefined');
        assert.equal(await manual.executeJavaScript('document.querySelector("p").click(); !!document.querySelector("[data-task-pointer]")'), false);
        assert.equal(await manual.executeJavaScript('window.open("https://example.org") === null'), true);
        assert.equal(hub.state().tabs.length, 1);
        hub.place(shell, { x: 1, y: 0, width: 2000, height: 600 });
        const view = shell.contentView.children.find(view => view.webContents === manual);
        assert.ok(view.getBounds().y >= 48);
        assert.ok(view.getBounds().width < 1100);
        for (const key of ['F6', 'l', 't']) {
            manual.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: key === 'F6' ? [] : ['control'] });
        }
        await until(() => shortcuts.length === 3);
        assert.deepEqual(shortcuts, ['address', 'address', 'new']);
        hub.place(shell, null);
        assert.ok(!shell.contentView.children.includes(view));
        assert.throws(() => hub.command({ type: 'navigate', url: 'http://localhost' }));
        const isolated = session.fromPartition('w-assistant-browsing', { cache: false });
        isolated.protocol.handle('https', () => new Response('<title>Independent</title>',
            { headers: { 'Content-Type': 'text/html' } }));
        const browsing = hub.command({ type: 'navigate', id, url: 'example.invalid/home' }).active;
        const general = webContents.fromId(browsing);
        assert.notEqual(browsing, id);
        assert.equal(general.session, isolated);
        assert.equal(isolated.isPersistent(), false);
        assert.ok(hub.state().tabs.find(item => item.id === browsing).general);
        hub.command({ type: 'zoom', id: browsing, factor: 1.2 });
        assert.ok(Math.abs(general.getZoomFactor() - 1.2) < 0.001);
        const deleted = once(general, 'destroyed');
        hub.command({ type: 'close', id: browsing });
        await deleted;
        const stop = new AbortController();
        const task = await hub.open(shops[0], stop.signal);
        assert.deepEqual(task.context.pages(), [task.page]);
        assert.equal(manual.debugger.isAttached(), false);
        await task.context.addInitScript(() => { window.task = true; });
        await task.page.goto(url);
        assert.deepEqual(await task.page.evaluate(() => [window.task, document.cookie, innerWidth > 500,
            typeof RTCPeerConnection]), [true, 'login=synthetic', true, 'function']);
        const [popup] = await Promise.all([task.page.waitForEvent('popup', { timeout: 5000 }), task.page.click('a')]);
        await popup.waitForURL('**/home?aavid=42', { timeout: 5000 });
        assert.equal((await popup.opener()), task.page);
        const extra = await task.context.newPage();
        await extra.goto('https://compass.jinritemai.com/shop/live-overview');
        assert.equal(task.context.pages().length, 3);
        assert.equal(await extra.evaluate(() => window.task), true);
        assert.equal(hub.state().autoReveal, true);
        hub.command({ type: 'autoReveal', enabled: false });
        task.show(popup);
        assert.equal(revealed.length, 0);
        assert.equal(hub.state().active, id);
        assert.ok(hub.state().tabs.some(tab => tab.waiting));
        assert.equal(hub.command({ type: 'follow' }).active, hub.state().tabs.find(tab => tab.waiting).id);
        task.resume();
        hub.command({ type: 'autoReveal', enabled: true });
        task.show(popup);
        assert.equal(hub.state().active, revealed.at(-1));
        const tab = hub.state().tabs.find(tab => tab.waiting);
        assert.equal(tab.url, 'https://qianchuan.jinritemai.com/home');
        assert.equal(tab.id, hub.state().active);
        assert.throws(() => hub.command({ type: 'close', id: tab.id }));
        task.resume();
        assert.equal(hub.state().tabs.some(tab => tab.waiting), false);
        await checkPointer(task, popup);
        const reveals = revealed.length;
        await popup.evaluate(() => {
            document.body.insertAdjacentHTML('beforeend', '<div class="aurora-qc-modal">升级通知<button>我知道了</button></div>' +
                '<div class="ant-modal">登录授权<button>我知道了</button></div><div id="captcha_container">滑块验证</div>');
        });
        await until(() => hub.state().tabs.some(item => item.id === tab.id && item.waiting));
        assert.equal(revealed.length, reveals + 1);
        assert.equal(await popup.locator('#captcha_container').count(), 1);
        await popup.mouse.move(110, 60);
        assert.equal(await popup.locator('[data-task-pointer]').count(), 0);
        assert.equal(await popup.locator('.ant-modal').count(), 1);
        await popup.evaluate(() => document.querySelector('#captcha_container').remove());
        await until(() => !hub.state().tabs.some(tab => tab.waiting));
        await until(async () => !await popup.locator('.aurora-qc-modal').count());
        await until(() => samples().length >= 2);
        assert.equal(samples().filter(item => item.kind === 'dialog').length, 2);
        assert.ok(samples().some(item => item.guard === 'auth'));
        await popup.evaluate(() => {
            document.body.insertAdjacentHTML('beforeend', '<div class="semi-modal">private-text' +
                '<input value="private-value"><button>private-button</button></div>');
        });
        await until(() => samples().some(item => item.guard === 'form'));
        const field = popup.locator('.semi-modal');
        await field.evaluate(node => { node.classList.add('still-open'); });
        await wait(400);
        assert.equal(samples().filter(item => item.guard === 'form').length, 1);
        await field.evaluate(node => { node.hidden = true; });
        await wait(400);
        await field.evaluate(node => { node.hidden = false; });
        await until(() => samples().filter(item => item.guard === 'form').length === 2);
        assert.doesNotMatch(fs.readFileSync(archive, 'utf8'), /private|aavid|甲店|button>|登录授权|升级通知|synthetic/);
        await extra.evaluate(() => {
            document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true"><canvas></canvas>' +
                '<div role="slider">拖动滑块完成拼图验证</div></div>');
        });
        await until(() => hub.state().tabs.some(item => item.waiting && item.host.startsWith('compass.')));
        assert.equal(await extra.locator('[role=slider]').count(), 1);
        await extra.close();
        assert.equal(task.context.pages().length, 2);
        await task.page.evaluate(() => {
            document.body.insertAdjacentHTML('beforeend', '<div class="notice-popup" style="position:fixed">' +
                '新功能通知<button>我知道了</button></div><div><div class="ant-modal-mask" style="position:fixed;inset:0"></div></div>' +
                '<div class="ant-modal">请登录<div class="semi-modal">升级通知<button>我知道了</button></div></div>');
        });
        await until(async () => !await task.page.locator('.notice-popup,.ant-modal-mask').count());
        assert.equal(await task.page.locator('.ant-modal .semi-modal').count(), 1);
        assert.equal(samples().filter(item => item.kind === 'mask').length, 1);
        assert.equal(samples().filter(item => item.kind === 'floating').length, 1);
        const other = await hub.open(shops[1], new AbortController().signal);
        await other.page.goto(url);
        assert.equal(await other.page.evaluate(() => document.cookie), '');
        assert.equal(other.context.pages().length, 1);
        await assert.rejects(other.page.goto('data:text/html,untrusted', { timeout: 1000 }));
        assert.equal(other.page.url(), url);
        const backup = archive + '.saved';
        fs.renameSync(archive, backup);
        fs.mkdirSync(archive);
        for (const page of [other.page, popup]) {
            await page.evaluate(load('./src/collector/notice-overlays').watchNoticeOverlays);
            await page.evaluate(() => {
                document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true">' +
                    '<h1>升级通知</h1><button aria-label="关闭">×</button><button>我知道了</button></div>');
            });
        }
        await wait(600);
        for (const page of [other.page, popup]) assert.equal(await page.locator('[role=dialog]').count(), 1);
        fs.rmdirSync(archive);
        fs.renameSync(backup, archive);
        stop.abort();
        await task.close();
        assert.ok(popup.isClosed() && task.page.isClosed());
        assert.deepEqual(hub.state().tabs.map(tab => tab.profile), [shops[0], shops[1]]);
        await other.close();
        assert.equal(manual.isDestroyed(), false);
        const collection = new AbortController();
        const before = revealed.length;
        const plans = await hub.open(shops[0], collection.signal, { collection: true });
        assert.equal(revealed.length, before + 1);
        const planId = hub.state().active;
        const planView = webContents.fromId(planId);
        await plans.page.goto('https://qianchuan.jinritemai.com/overall-prom?aavid=42');
        await plans.page.evaluate(load('./src/collector/collection-status').renderCollectionStatus, { title: '千川' });
        hub.place(shell, { x: 20, y: 100, width: 980, height: 500 });
        await plans.close({ keepPlan: true });
        assert.equal(hub.state().tabs.find(t => t.id === planId)?.source, 'manual');
        assert.equal(planView.debugger.isAttached(), false);
        assert.equal(await planView.executeJavaScript('!!document.getElementById("w-assistant-collection-status")'), false);
        hub.command({ type: 'select', id });
        const second = await hub.open(shops[1], collection.signal, { collection: true });
        assert.equal(hub.state().active, id);
        assert.equal(revealed.length, before + 1);
        await second.page.goto('https://qianchuan.jinritemai.com/overall-prom');
        await second.close({ keepPlan: true });
        assert.equal(hub.state().tabs.length, 2);
        const left = once(planView, 'destroyed');
        hub.command({ type: 'close', id: planId });
        await left;
        hub.command({ type: 'autoReveal', enabled: false });
        const quiet = await hub.open(shops[2], new AbortController().signal, { collection: true });
        assert.equal(hub.state().active, id);
        await quiet.close();
        const closed = once(manual, 'destroyed');
        hub.command({ type: 'close', id });
        await closed;
        assert.deepEqual(hub.state().tabs, []);
    }
    await hub.close();
    await hub.close();
    shell.destroy();
}

if (process.versions.electron) {
    const { app } = require('electron');
    const [directory, phase] = process.argv.slice(-2);
    app.setPath('userData', directory);
    app.on('window-all-closed', () => {});
    app.whenReady().then(() => exercise(path.join(directory, 'profiles'), phase === 'restart'))
        .then(() => app.exit(0), error => { console.error(error); app.exit(1); });
} else {
    const { spawnSync } = require('node:child_process');
    const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wa-embedded-'));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    try {
        for (const phase of ['first', 'restart']) {
            const run = spawnSync(require('electron'), [__filename, directory, phase],
                { windowsHide: true, stdio: 'inherit', timeout: 45000, env });
            assert.equal(run.status, 0, run.error?.message || phase);
        }
        console.log('内置浏览器运行、隔离和重启校验通过');
    } finally {
        fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    }
}
