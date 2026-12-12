const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const renderer = path.resolve(__dirname, '../src/presentation/renderer');
const settingsJs = fs.readFileSync(path.join(renderer, 'settings.js'), 'utf8');
const settingsHtml = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

class Element {
    value = '';
    textContent = '';
    dataset = {};
    listeners = new Map();
    children = [];
    selectors = new Map();
    addEventListener(event, fn) { this.listeners.set(event, fn); }
    emit(event, target = this) { return this.listeners.get(event)?.({ target, preventDefault() {} }); }
    showModal() { this.open = true; }
    close() { this.open = false; this.emit('close'); }
    setAttribute() {}
    removeAttribute() {}
    focus() {}
    cloneNode() { return new Element(); }
    append(child) { child.parent = this; this.children.push(child); }
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
    replaceChildren() { this.children = []; }
    querySelector(key) {
        if (!this.selectors.has(key)) this.selectors.set(key, new Element());
        return this.selectors.get(key);
    }
}

const link = id => ({ id, documentUrl: `https://test.feishu.cn/base/${id}?table=tbl${id}`, appToken: id, tableId: 'tbl' + id });

async function openSettings(initial = {}, saveGate, window = {}) {
    const saved = { appId: '', hasAppSecret: false, resources: [], ...initial };
    const timers = new Set();
    const tests = [];
    const patches = [];
    const elements = new Map([...settingsHtml.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
    const get = id => elements.get(id);
    const document = Object.assign(new EventTarget(), { getElementById: get });
    get('feishuResourceTemplate').content = { firstElementChild: new Element() };
    function runTimers() {
        for (const fn of [...timers]) {
            timers.delete(fn);
            fn();
        }
    }
    vm.runInNewContext(settingsJs, {
        document, window, HTMLElement: Element,
        URL, AbortController, AbortSignal, crypto: { randomUUID },
        setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
        async fetch(url, { method, body, signal }) {
            if (method === 'POST') {
                assert.equal(url, '/api/settings/feishu/test');
                return new Promise(resolve => tests.push({
                    body: JSON.parse(body), signal, reply(data = { ok: true, message: '成功' }) { resolve(Response.json(data)); }
                }));
            }
            assert.equal(url, '/api/settings/feishu');
            if (method === 'PATCH') {
                if (saveGate) await saveGate;
                const payload = JSON.parse(body);
                patches.push(payload);
                const { appSecret, expectedResources, ...metadata } = payload;
                if (expectedResources && JSON.stringify(saved.resources) !== JSON.stringify(expectedResources)) {
                    return Response.json({ error: '其他窗口已更新链接。' }, { status: 409 });
                }
                Object.assign(saved, metadata);
                if (appSecret !== undefined) saved.hasAppSecret = Boolean(appSecret);
            }
            return Response.json(saved);
        }
    });
    function credential(id, value) {
        const input = get(id);
        input.value = value;
        input.emit('input');
    }
    const list = get('feishuResourceList');
    const field = (index, key) => list.children[index].querySelector(`[name="${key}"]`);
    const part = (index, key) => list.children[index].querySelector(`[data-${key}]`);
    function edit(index, key, value) {
        const input = field(index, key);
        input.value = value;
        list.children[index].emit('input', input);
    }
    const save = () => get('feishuSettingsForm').emit('submit');
    const open = async () => { get('openSettings').emit('click'); await flush(); };
    await open();
    return { get, tests, patches, runTimers, credential, list, field, part, edit, save, saved, open, document };
}

test('desktop Settings opens from the toolbar and Ctrl+, without a menu event', async () => {
    const window = {};
    vm.runInNewContext(fs.readFileSync(path.join(renderer, '../preload.js'), 'utf8'), {
        process: { platform: 'win32', versions: {} },
        require() {
            return {
                contextBridge: { exposeInMainWorld(name, api) { window[name] = api; } },
                ipcRenderer: { on() {} }
            };
        }
    });
    const { get, document } = await openSettings({}, undefined, window);
    assert.equal(get('settingsDialog').open, true);
    get('closeSettings').emit('click');
    assert.equal(get('settingsDialog').open, false);
    const shortcut = Object.assign(new Event('keydown', { cancelable: true }), { key: ',', ctrlKey: true });
    document.dispatchEvent(shortcut);
    assert.equal(get('settingsDialog').open, true);
    assert.equal(shortcut.defaultPrevented, true);
});

test('adds, edits and removes resource rows while retaining shared credentials and omitting blank rows', async () => {
    const { get, patches, saved, edit, list, part, credential, save, open, field } = await openSettings();
    assert.equal(list.children.length, 1);
    edit(0, 'documentUrl', link('One').documentUrl);
    assert.equal(field(0, 'appToken').value, 'One');
    get('addFeishuResource').emit('click');
    edit(1, 'documentUrl', link('Two').documentUrl);
    get('addFeishuResource').emit('click');
    credential('feishuAppId', 'cli_test');
    credential('feishuAppSecret', 'new-secret');
    await save();
    assert.equal(patches[0].appSecret, 'new-secret');
    assert.deepEqual(patches[0].expectedResources, []);
    assert.deepEqual(saved.resources.map(row => row.tableId), ['tblOne', 'tblTwo']);
    const retained = saved.resources[1];
    get('closeSettings').emit('click');
    await open();
    assert.equal(list.children.length, 2);
    assert.equal(get('feishuAppSecret').value, '');
    part(0, 'remove-resource').emit('click');
    await save();
    assert.deepEqual(saved.resources, [retained]);
    assert.equal(Object.hasOwn(patches[1], 'appSecret'), false);
    part(0, 'remove-resource').emit('click');
    await save();
    assert.deepEqual(saved.resources, []);
    assert.equal(saved.hasAppSecret, true);
    assert.equal(list.children.length, 1);
});

test('tests each complete draft independently, coalesces edits, and cancels requests after removal or close', async () => {
    const { get, tests, credential, edit, part, runTimers } = await openSettings();
    credential('feishuAppId', 'cli_test');
    credential('feishuAppSecret', 'test-secret');
    runTimers();
    assert.equal(part(0, 'test-resource').disabled, true);
    assert.equal(tests.length, 0);
    edit(0, 'documentUrl', link('One').documentUrl);
    get('addFeishuResource').emit('click');
    edit(1, 'documentUrl', link('Two').documentUrl);
    part(0, 'test-resource').emit('click');
    runTimers();
    assert.equal(tests.length, 2);
    assert.deepEqual(tests[0].body, { appId: 'cli_test', appSecret: 'test-secret', documentUrl: link('One').documentUrl, appToken: 'One', tableId: 'tblOne' });
    edit(1, 'documentUrl', link('Next').documentUrl);
    edit(1, 'documentUrl', link('Last').documentUrl);
    assert.equal(tests[1].signal.aborted, true);
    assert.equal(tests[0].signal.aborted, false);
    runTimers();
    tests[0].reply();
    tests[1].reply({ ok: false, message: '旧结果' });
    await flush();
    assert.equal(tests.length, 3);
    assert.equal(tests[2].body.tableId, 'tblLast');
    assert.equal(part(0, 'connection-status').dataset.state, 'success');
    assert.notEqual(part(1, 'connection-status').textContent, '旧结果');
    part(1, 'remove-resource').emit('click');
    assert.ok(tests[2].signal.aborted);
    part(0, 'test-resource').emit('click');
    get('closeSettings').emit('click');
    assert.ok(tests[3].signal.aborted);
    tests[2].reply();
    tests[3].reply();
    await flush();
    assert.equal(part(0, 'connection-status').textContent, '');
});

test('limits test concurrency across resources and handles saved secrets, Wiki overrides and quick saves', async () => {
    const oldWiki = { ...link('A'), documentUrl: 'https://test.feishu.cn/wiki/Old' };
    const { get, tests, runTimers, save, edit, field, credential } = await openSettings({
        appId: 'cli_test', hasAppSecret: true, resources: [oldWiki, link('B'), link('C')]
    });
    runTimers();
    assert.equal(tests.length, 2);
    assert.equal(Object.hasOwn(tests[0].body, 'appSecret'), false);
    tests[1].reply();
    await flush();
    assert.equal(tests.length, 3);
    assert.equal(tests[2].body.appToken, 'C');
    tests[0].reply();
    tests[2].reply();
    await flush();
    edit(0, 'documentUrl', 'https://test.feishu.cn/wiki/New');
    assert.equal(field(0, 'appToken').value, '');
    assert.equal(field(0, 'tableId').value, '');
    credential('feishuAppSecret', 'new-secret');
    await save();
    runTimers();
    assert.equal(tests.length, 5);
    assert.equal(tests[3].body.documentUrl, 'https://test.feishu.cn/wiki/New');
    assert.equal(Object.hasOwn(tests[3].body, 'appSecret'), false);
    get('feishuClearSecret').emit('click');
    assert.ok(tests[3].signal.aborted);
    tests[3].reply();
    tests[4].reply();
    await flush();
    runTimers();
    assert.equal(tests.length, 5);
    get('feishuClearSecret').emit('click');
    runTimers();
    assert.equal(tests.length, 7);
});

test('offers reload on overlapping list edits and preserves remote links when saving credentials only', async () => {
    const { get, saved, patches, list, credential, edit, save, field } = await openSettings({ resources: [link('A')] });
    saved.resources.push(link('B'));
    edit(0, 'documentUrl', link('Other').documentUrl);
    await save();
    assert.ok(get('saveFeishuSettings').disabled);
    assert.equal(get('retryFeishuSettings').hidden, false);
    assert.equal(field(0, 'appToken').value, 'Other');
    await get('retryFeishuSettings').emit('click');
    assert.equal(list.children.length, 2);
    assert.equal(field(0, 'appToken').value, 'A');
    saved.resources.push(link('C'));
    credential('feishuAppId', 'cli_other');
    await save();
    assert.deepEqual(patches.at(-1), { appId: 'cli_other' });
    assert.equal(list.children.length, 3);
});

test('resumes automatic tests after the dialog reopens during a pending save', async () => {
    let finish;
    const gate = new Promise(resolve => { finish = resolve; });
    const { get, tests, runTimers, save, credential, open } = await openSettings({
        appId: 'cli_old', hasAppSecret: true, resources: [link('A')]
    }, gate);
    credential('feishuAppId', 'cli_new');
    runTimers();
    assert.equal(tests.length, 1);
    const pending = save();
    get('closeSettings').emit('click');
    assert.ok(tests[0].signal.aborted);
    await open();
    tests[0].reply();
    runTimers();
    assert.equal(tests.length, 1);
    finish();
    await pending;
    runTimers();
    assert.equal(tests.length, 2);
    assert.equal(tests[1].body.appId, 'cli_new');
});
