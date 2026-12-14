const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { origin } = require('../src/collector/qianchuan-browser/network');
const { guardDispatch, enterFromDoudian } = require('../src/collector/qianchuan-browser/entry');

const dian = 'https://fxg.jinritemai.com/ffa/mshop/homepage/index';
const dispatch = 'bytedance://dispatch_message/';

function documentFixture(href, main = true) {
    const navigations = [];
    class Frame {
        set src(value) { navigations.push(value); this.address = value; }
        get src() { return this.address; }
        setAttribute(name, value) { navigations.push([name, value]); }
    }
    const window = {};
    const realm = vm.createContext({ window, top: main ? window : {}, HTMLIFrameElement: Frame, location: new URL(href) });
    const install = () => vm.runInContext('(' + guardDispatch + ')()', realm);
    return { Frame, install, navigations };
}

test('the exact bridge address is dropped before a frame navigation, including repeated initialization', () => {
    const { Frame, install, navigations } = documentFixture(origin + '/home');
    install();
    const setter = Object.getOwnPropertyDescriptor(Frame.prototype, 'src').set;
    install();
    assert.equal(Object.getOwnPropertyDescriptor(Frame.prototype, 'src').set, setter);
    const frame = new Frame();
    frame.src = 'about:blank';
    frame.src = dispatch;
    frame.setAttribute('SRC', dispatch);
    assert.equal(frame.src, 'about:blank');
    assert.deepEqual(navigations, ['about:blank']);
    const other = [origin + '/home', 'bytedance://other/', dispatch + 'details', dispatch + '?param=test', 'https://example.org/'];
    for (const address of other) frame.src = address;
    frame.setAttribute('title', dispatch);
    assert.deepEqual(navigations, ['about:blank', ...other, ['title', dispatch]]);
});

test('leaves DouDian, unrelated origins and nested pages untouched', () => {
    for (const [url, main] of [[dian, true], [origin + '.example.org/', true], [origin, false]]) {
        const { Frame, install, navigations } = documentFixture(url, main);
        install();
        const frame = new Frame();
        frame.src = dispatch;
        assert.deepEqual(navigations, [dispatch]);
    }
});

function fixture() {
    const steps = [];
    let current = 'about:blank';
    const child = {
        url: () => origin + '/home',
        waitForURL: async predicate => { assert.ok(predicate(new URL(child.url()))); },
        isClosed: () => false,
        close: async () => steps.push('close')
    };
    const entry = {
        filter: () => entry, or: () => entry, first: () => entry, waitFor: async () => {}, count: async () => 1,
        nth: () => entry, boundingBox: async () => ({ x: 220, y: 18, width: 63, height: 20 }),
        scrollIntoViewIfNeeded: async () => steps.push('scroll'),
        evaluate: async () => steps.push('point'),
        hover: async () => steps.push('hover'), click: async () => steps.push('click')
    };
    const page = {
        addInitScript: async fn => steps.push(fn.name),
        bringToFront: async () => steps.push('front'),
        goto: async url => { current = url; steps.push(url); },
        url: () => current,
        locator: () => ({ first: () => ({ isVisible: async () => page.challenged ?? false }) }),
        isClosed: () => false,
        getByText: (text, options) => {
            assert.equal(text, '巨量千川');
            assert.equal(options.exact, true);
            return entry;
        },
        waitForEvent: async event => { steps.push(event); return child; }
    };
    return { steps, entry, page, child };
}

test('uses the unique top DouDian entry and listens for its own popup before clicking', async () => {
    const { steps, page, child } = fixture();
    const popup = await enterFromDoudian(page, new AbortController().signal, () => {});
    assert.equal(popup, child);
    assert.deepEqual(steps, ['watchNoticeOverlays', 'installPointer', dian, 'front', 'scroll', 'point', 'hover', 'popup', 'click']);
});

test('stopping while the pointer approaches the DouDian entry prevents the hover and popup', async () => {
    const { steps, entry, page } = fixture();
    const controller = new AbortController();
    entry.evaluate = async () => controller.abort();
    await assert.rejects(enterFromDoudian(page, controller.signal, () => {}), { name: 'AbortError' });
    assert.ok(!steps.includes('hover') && !steps.includes('click'));
});

test('a visible slider on the DouDian page gets a manual prompt before the Qianchuan entry is used', async () => {
    const { page, child, steps } = fixture();
    page.challenged = true;
    const events = [];
    const popup = await enterFromDoudian(page, AbortSignal.timeout(3000), (message, waiting) => {
        if (waiting === undefined) return;
        assert.ok(!steps.includes('click'));
        events.push([message, waiting]);
        if (waiting) page.challenged = false;
    });
    assert.equal(popup, child);
    assert.deepEqual(events, [
        ['遇到滑块验证码，请在 Chrome 完成抖店验证', true],
        ['正在重新核对抖店入口', false]
    ]);
});

test('never guesses when the top entry is ambiguous or redirects to an unrelated site', async () => {
    const { page, entry, steps } = fixture();
    entry.count = async () => 2;
    await assert.rejects(enterFromDoudian(page, new AbortController().signal, () => {}));
    assert.ok(!steps.includes('click'));
    entry.count = async () => 1;
    page.url = () => 'https://example.org/';
    await assert.rejects(enterFromDoudian(page, new AbortController().signal, () => {}));
    assert.ok(!steps.includes('click'));
});
