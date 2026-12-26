const test = require('node:test');
const assert = require('node:assert/strict');
const { registerBrowserBridge } = require('../src/presentation/browser-bridge');

test('仅总控主框架能访问内置标签，网页、其他窗口及子框架均不能控制店铺会话', () => {
    const handlers = new Map();
    const frame = { url: 'http://127.0.0.1:28888/#browser' };
    const contents = { mainFrame: frame, isDestroyed: () => false, getZoomFactor: () => 1.25 };
    const win = { webContents: contents, isDestroyed: () => false };
    const calls = [];
    const browser = { state: () => ({ tabs: [] }), command: value => calls.push(value), place: (...args) => calls.push(args) };
    registerBrowserBridge({ handle: (name, method) => handlers.set(name, method) }, browser,
        () => win, () => 'http://127.0.0.1:28888');
    const source = { sender: contents, senderFrame: frame };
    for (const action of handlers.values()) {
        assert.throws(() => action({ ...source, sender: {} }));
        assert.throws(() => action({ ...source, senderFrame: { ...frame } }));
        frame.url = 'https://fxg.jinritemai.com/';
        assert.throws(() => action(source));
        frame.url = 'http://127.0.0.1:28888/#browser';
    }
    assert.equal(calls.length, 0);
    const command = { type: 'follow' };
    handlers.get('browser:command')(source, command);
    handlers.get('browser:place')(source, { x: 8, y: 100, width: 900, height: 500 });
    handlers.get('browser:place')(source, null);
    assert.deepEqual(calls, [command, [win, { x: 8, y: 100, width: 900, height: 500 }], [win, null]]);
    assert.equal(handlers.get('browser:state')(source).shops.length, 3);
});
