const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { BrowserSettings, connect, trackTaskPage } = require('../src/collector/qianchuan-browser/connection');
const { origin, paths, observe } = require('../src/collector/qianchuan-browser/network');
const { readIdentity, shopName, shopOrder, shops, loginChoice, openShops } = require('../src/collector/qianchuan-browser/shop');

const verificationProgress = [
    ['遇到滑块验证码，请在 Chrome 完成千川验证', true],
    ['正在重新核对千川账户', false]
];

test('a slider at first login or during a shop change pauses the account check and waits for the new ID', async () => {
    const events = [];
    let challenged = true, switched = false;
    const locator = {
        scrollIntoViewIfNeeded: async () => {}, evaluate: async () => {},
        filter: () => locator, hover: async () => {}, click: async () => {},
        and: () => ({ ...locator, click: async () => { challenged = switched = true; } })
    };
    const page = {
        bringToFront: async () => {},
        isClosed: () => false, locator: () => locator, getByText: () => locator,
        url: () => origin + (challenged && !switched ? '/login' : '/home?aavid=' + (switched ? '456' : '123')),
        evaluate: async () => challenged ? { verification: true } :
            { name: switched ? shops[1] : shops[0], account: switched ? '456' : '123' }
    };
    const browser = await openShops(page, 'products', AbortSignal.timeout(3000), (message, waiting) => {
        events.push([message, waiting]);
        if (waiting) challenged = false;
    });
    assert.deepEqual(events, verificationProgress);
    assert.equal((await browser.select(shops[1])).account, '456');
    assert.deepEqual(events.slice(2), verificationProgress);
});

test('parallel checks share one slider notice and reject a changed account after manual verification', async () => {
    const events = [];
    let challenged = false, account = '123';
    const page = {
        isClosed: () => false, url: () => origin + '/home?aavid=' + account,
        evaluate: async () => challenged ? { verification: true } : { name: shops[0], account }
    };
    const browser = await openShops(page, 'performance', AbortSignal.timeout(3000), (message, waiting) => {
        events.push([message, waiting]);
        if (waiting) {
            account = '456';
            challenged = false;
        }
    });
    const { verify } = await browser.select(shops[0]);
    challenged = true;
    await Promise.all([assert.rejects(verify(), /账户/), assert.rejects(verify(), /账户/)]);
    assert.deepEqual(events, verificationProgress);
});

test('a slider while logging back into the current shop can be cancelled without resuming', async () => {
    const controller = new AbortController();
    const events = [];
    let challenged = false;
    const page = {
        isClosed: () => false, url: () => origin + (challenged ? '/login' : '/home?aavid=123'),
        evaluate: async () => challenged ? { verification: true } : { name: shops[0], account: '123' }
    };
    const browser = await openShops(page, 'products', controller.signal, (message, waiting) => {
        if (waiting === undefined) return;
        events.push([message, waiting]);
        if (waiting) controller.abort();
    });
    const { verify } = await browser.select(shops[0]);
    challenged = true;
    await assert.rejects(verify(), { name: 'AbortError' });
    assert.deepEqual(events, verificationProgress.slice(0, 1));
});

test('a closed page during a slider clears the pending notice and stops account checks', async () => {
    const events = [];
    let closed = false;
    const page = {
        isClosed: () => closed, url: () => origin + '/home',
        evaluate: async () => ({ verification: true })
    };
    await assert.rejects(openShops(page, 'products', AbortSignal.timeout(3000), (message, waiting) => {
        events.push(waiting);
        if (waiting) closed = true;
    }), /已关闭/);
    assert.deepEqual(events, [true, false]);
});

test('a shop name may switch before the header and URL have received the new advertiser ID', async () => {
    let switched = false, reads = 0, account = '123';
    const locator = {
        scrollIntoViewIfNeeded: async () => {}, evaluate: async () => {},
        filter: () => locator, hover: async () => {}, click: async () => {},
        and: () => ({ ...locator, click: async () => { switched = true; } })
    };
    const page = {
        bringToFront: async () => {},
        isClosed: () => false, goto: async () => {}, locator: () => locator, getByText: () => locator,
        url: () => origin + '/overall-prom?aavid=' + account,
        evaluate: async () => {
            if (switched && ++reads === 2) account = '456';
            return { name: switched ? shops[1] + '-6' : shops[0], account };
        }
    };
    const browser = await openShops(page, 'performance', AbortSignal.timeout(4000), () => {});
    assert.equal((await browser.select(shops[1])).account, '456');
});

test('a login redirect during collection waits for the shop to return and rechecks identity', async () => {
    let current = origin + '/home?aavid=123';
    const messages = [];
    const page = {
        isClosed: () => false, goto: async () => {}, url: () => current,
        evaluate: async () => ({ name: shops[0], account: '123' })
    };
    const browser = await openShops(page, 'products', AbortSignal.timeout(4000), text => {
        messages.push(text);
        if (text.includes('登录')) current = origin + '/overall-prom?aavid=123';
    });
    const { verify } = await browser.select(shops[0]);
    current = origin + '/login';
    await verify(page);
    assert.match(messages.at(-1), /登录/);
    let reads = 0;
    page.evaluate = async () => ++reads > 1 ? { name: shops[0], account: '123' } : null;
    await verify(page);
    assert.equal(reads, 2);
    page.evaluate = async () => ({ name: shops[1], account: '123' });
    await assert.rejects(verify(page), /账户/);
});

test('切回原店铺时更新采集进度，当前已是原店铺时不提示', async () => {
    let shop = shops[0];
    const messages = [];
    const control = {
        scrollIntoViewIfNeeded: async () => {}, evaluate: async () => {},
        hover: async () => {}, click: async () => {}, filter: () => control,
        and: name => ({ ...control, async click() { shop = name; } })
    };
    const page = {
        isClosed: () => false, url: () => origin + '/home', bringToFront: async () => {},
        locator: () => control, getByText: name => name,
        evaluate: async () => ({ name: shop, account: shop === shops[0] ? '123' : '456' })
    };
    const browser = await openShops(page, 'products', AbortSignal.timeout(3000), text => messages.push(text));
    await browser.restore();
    assert.deepEqual(messages, []);
    await browser.select(shops[1]);
    await browser.restore();
    assert.equal(shop, shops[0]);
    assert.match(messages.at(-1) ?? '', /恢复原店铺/);
});

test('the login picker only chooses a unique configured shop, honors the live alias and rejects duplicate labels', () => {
    assert.equal(loginChoice([shops[0] + '-2', shops[1], shops[2]], 'products'), shops[1]);
    assert.equal(loginChoice([shops[1], shops[1] + '-6'], 'performance'), shops[1] + '-6');
    assert.equal(loginChoice([shops[0], shops[0], shops[1]], 'products'), undefined);
    assert.equal(loginChoice(['unconfigured'], 'performance'), undefined);
    assert.equal(loginChoice([shops[0], shops[1]], 'products', shops[1]), shops[1]);
    assert.equal(loginChoice([shops[2]], 'products', shops[1]), undefined);
});

test('内置千川在唯一店铺入口自动登录时不弹出手动验证', async () => {
    let entered = false;
    const notices = [];
    const labels = { allTextContents: async () => [shops[0], shops[2]], and: target => ({
        scrollIntoViewIfNeeded: async () => {}, evaluate: async () => {}, click: async () => { entered = target; }
    }) };
    const page = {
        url: () => origin + (entered ? '/home?aavid=100' : '/login'),
        isClosed: () => false, bringToFront: async () => {}, getByText: name => name, locator: () => labels,
        evaluate: async () => entered ? { name: entered, account: '100' } : null
    };
    const accounts = await openShops(page, 'products', AbortSignal.timeout(2000), (message, waiting) => {
        if (waiting) notices.push(message);
    }, shops[2]);
    assert.equal((await accounts.select(shops[2])).account, '100');
    assert.deepEqual(notices, []);
});

test('内置千川窄屏账户只接受唯一头像内与页面编号一致的店铺', async () => {
    const avatar = {
        getClientRects: () => [1], checkVisibility: () => true,
        querySelectorAll: selector => selector === '.shop-name.gray' ? [{ title: 'ID: 100' }] : [{ textContent: shops[0] }]
    };
    let avatars = [avatar];
    const document = { querySelectorAll: selector => selector.includes('.account-info-container') ? avatars : [] };
    const page = {
        url: () => origin + '/home?aavid=100',
        evaluate: async (fn, options) => vm.runInNewContext('(' + fn + ')', { document })(options)
    };
    const read = () => readIdentity(page, true, undefined, true);
    assert.deepEqual(await read(), { name: shops[0], account: '100' });
    assert.equal(await readIdentity(page, true), null);
    avatars = [avatar, avatar];
    assert.equal(await read(), null);
    avatars = [avatar];
    page.url = () => origin + '/home?aavid=200';
    assert.equal(await read(), null);
    page.url = () => origin + '/home';
    assert.equal(await read(), null);
});

test('orders current shop first and refuses inconsistent or ambiguous advertiser IDs', async () => {
    const name = shopName(shops[1], 'performance');
    assert.equal(name, 'chikoku女鞋旗舰店-6');
    assert.deepEqual(shopOrder(name, 'performance'), [shops[1], shops[0], shops[2]]);
    const page = { url: () => origin + '/overall-prom?aavid=84', evaluate: async () => ({ name, account: '42' }) };
    assert.equal(await readIdentity(page), null);
    page.url = () => origin + '/overall-prom?aavid=42&aavid=42';
    assert.equal(await readIdentity(page), null);
    page.url = () => origin + '/overall-prom?aavid=42';
    assert.deepEqual(await readIdentity(page), { name, account: '42' });
    page.evaluate = async () => ({ name, account: '' });
    assert.equal(await readIdentity(page, true), null);
    page.url = () => 'https://example.org/overall-prom?aavid=42';
    assert.equal(await readIdentity(page), null);
});

test('Chrome configuration stores only DPAPI bytes, supports replacing and clearing, rejects invalid profiles', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wc-settings-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const fakeDpapi = async (operation, input) => Buffer.from(input).reverse().toString('base64');
    const settings = new BrowserSettings(dir, fakeDpapi);
    const first = 'a'.repeat(39) + '_last';
    assert.deepEqual(await settings.view(), { profile: 'Default', hasToken: false });
    const view = await settings.patch({ profile: 'Profile 2', token: ' PLAYWRIGHT_MCP_EXTENSION_TOKEN=' + first + '\n' });
    assert.deepEqual(view, { profile: 'Profile 2', hasToken: true });
    assert.deepEqual(await fs.readFile(path.join(dir, 'playwright-token.dpapi')), Buffer.from(first).reverse());
    for (const invalid of [{ profile: '../../' }, { profile: 'Profile 1?test' }, { token: 'bad' },
        { token: first, clearToken: true }, { url: 'extension://chrome' }]) {
        await assert.rejects(settings.patch(invalid));
    }
    assert.deepEqual(await new BrowserSettings(dir, fakeDpapi).read(), { profile: 'Profile 2', token: first });
    await settings.patch({ token: first + 'b' });
    assert.equal((await settings.read()).token, first + 'b');
    await settings.patch({ clearToken: true });
    assert.deepEqual(await settings.read(), { profile: 'Profile 2', token: '' });
});

test('manual pairing creates only a task tab and preserves the existing selection', async () => {
    const existing = { closed: false, close() { this.closed = true; } };
    let closed = 0, disconnected = 0;
    const context = { pages: () => [existing], newPage: async () => ({ close: async () => closed++ }) };
    const chromium = { connectOverCDP: async (endpoint, options) => {
        assert.equal(endpoint, 'extension://chrome/Profile%201');
        assert.equal(options.noDefaults, true);
        assert.equal(options.headers['x-playwright-extension-token'], undefined);
        assert.notEqual(options.headers['x-playwright-extension-close-tabs-on-disconnect'], 'true');
        return { contexts: () => [context], close: async () => disconnected++ };
    } };
    const session = await connect({ profile: 'Profile 1' }, undefined, chromium);
    await session.close();
    await session.close();
    assert.equal(existing.closed, false);
    assert.equal(closed, 1);
    assert.equal(disconnected, 1);
});

test('token mode reuses only the blank tab of the fresh extension session', async () => {
    let closed = 0;
    const blank = { url: () => 'about:blank', close: async () => closed++ };
    const chromium = { connectOverCDP: async () => ({
        contexts: () => [{ pages: () => [blank] }], close: async () => {}
    }) };
    const session = await connect({ profile: 'Default', token: 'sample' }, undefined, chromium);
    assert.equal(session.page, blank);
    await session.close();
    assert.equal(closed, 1);
});

test('a transient extension detach only resumes the original marked document and ignores existing lookalike tabs', async () => {
    let marker;
    const url = () => origin + '/home?aavid=123';
    const existing = { url, isClosed: () => false, evaluate: async () => { throw new Error('existing tab touched'); } };
    let closed = false;
    const tab = {
        url, isClosed: () => closed, addInitScript: async (fn, id) => { if (fn.name === 'guardDispatch') marker = id; },
        context: () => context, evaluate: async (fn, value) => {
            if (fn.name === 'guardDispatch') assert.equal(value, marker);
        }
    };
    const context = new EventEmitter();
    context.pages = () => [existing, tab];
    const tracker = await trackTaskPage(tab);
    closed = true;
    const other = { url, isClosed: () => false, evaluate: async () => false };
    const replacement = { ...other, addInitScript: async () => {}, evaluate: async (_, id) => Boolean(marker && id === marker) };
    context.emit('page', other);
    context.emit('page', replacement);
    assert.equal(await tracker.recover(tab, new AbortController().signal), replacement);
    const next = {
        ...replacement, url: () => origin + '/overall-prom?aavid=123',
        addInitScript: async (fn, value) => { (next.installed ??= []).push([fn.name, value]); }
    };
    replacement.isClosed = () => true;
    context.emit('page', next);
    assert.equal(await tracker.recover(replacement, new AbortController().signal), next);
    assert.deepEqual(next.installed, [['guardDispatch', marker], ['watchNoticeOverlays', undefined], ['installPointer', undefined]]);
    tracker.dispose();
    assert.equal(context.listenerCount('page'), 0);
});

test('cancel while pairing cleans up late connections without creating a task tab', async () => {
    const controller = new AbortController();
    const relay = Promise.withResolvers();
    const finished = Promise.withResolvers();
    const chromium = { connectOverCDP: () => relay.promise };
    const connecting = connect({ profile: 'Default' }, controller.signal, chromium);
    controller.abort();
    await assert.rejects(connecting, { name: 'AbortError' });
    let called = false;
    relay.resolve({ contexts() { called = true; }, close: async () => finished.resolve() });
    await finished.promise;
    assert.equal(called, false);
});

test('pairing failures never include the extension token or browser exceptions', async () => {
    const token = 'example'.repeat(6);
    const chromium = { connectOverCDP: async (url, options) => {
        assert.equal(options.headers['x-playwright-extension-token'], token);
        throw new Error('diagnostic ' + token);
    } };
    await assert.rejects(connect({ profile: 'Default', token }, undefined, chromium), err =>
        /Chrome/.test(err.message) && !err.message.includes(token) && !err.message.includes('diagnostic'));
});

test('only tracks same-frame report requests scoped to the current account and replays selected headers', async () => {
    const page = new EventEmitter();
    const frame = {};
    page.mainFrame = () => frame;
    page.url = () => origin + '/overall-prom?aavid=42';
    const listener = observe(page, '42');
    const post = (url, values = {}) => page.emit('request', {
        url: () => url, frame: () => frame, method: () => 'POST',
        postDataJSON: () => ({ aavid: '42', reqFrom: 'compareTrend' }),
        headers: () => ({ 'content-type': 'application/json', cookie: 'no', authorization: 'no', 'x-unrelated': 'no' }),
        response: async () => ({ status: () => 200, json: async () => ({ status_code: 0 }) }),
        ...values
    });
    const base = origin + paths.material + '?reqFrom=compareTrend';
    post(base + '&aavid=41');
    post(base + '&aavid=42&aavid=42');
    post(base.replace(origin, 'https://other.example'));
    post(base.replace(paths.material, '/unrelated'));
    post(base, { frame: () => ({}) });
    post(base, { postDataJSON: () => ({ aavid: '43' }) });
    post(base);
    assert.equal(listener.records.length, 1);
    const [record] = listener.records;
    assert.equal(record.status, undefined);
    assert.equal(await record.done, record);
    assert.equal(record.status, 200);
    page.evaluate = async (fn, arg) => {
        assert.deepEqual(arg.headers, { 'content-type': 'application/json' });
        return { status: 200, response: { ok: true } };
    };
    assert.equal((await record.replay({})).status, 200);
    let intercepted = false;
    const legacyFetch = async (input, options) => {
        try { intercepted = !!JSON.parse(options?.body)?.DataSetKey; } catch {}
        // The extension inspects the request before passing the original arguments to fetch.
        new Request(input, options);
        const request = new Request(input, options);
        return Response.json(await request.json());
    };
    page.evaluate = async (fn, arg) => vm.runInNewContext('(' + fn + ')(arg)', {
        arg, URL, Request, Blob, fetch: legacyFetch, location: new URL(page.url()), AbortSignal
    });
    const body = { DataSetKey: 'roi2_product_analysis' };
    const saved = await record.replay(body, 'roi2-material-analysis-associated-product');
    assert.equal(saved.status, 200, 'extensions must be able to inspect the request without consuming the POST body');
    assert.equal(intercepted, false, 'the legacy userscript must not independently archive Web queries');
    assert.deepEqual(saved.response, body);
    page.url = () => origin + '/overall-prom?aavid=43';
    await assert.rejects(record.replay({}));
    listener.dispose();
    assert.equal(page.listenerCount('request'), 0);
});
