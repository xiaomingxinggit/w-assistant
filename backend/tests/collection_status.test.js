const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createCollectionStatus } = require('../src/collector/collection-status');

test('页面正在重载时合并密集进度，渲染出错后继续显示最新状态，关闭和停止后不再投递', async () => {
    const page = new EventEmitter();
    const blocked = Promise.withResolvers();
    const messages = [];
    page.evaluate = async (_fn, status) => {
        messages.push(status?.message);
        if (messages.length === 1) await blocked.promise;
    };
    const status = createCollectionStatus();
    status.attach(page);
    const update = message => status.update({ title: '千川商品', message, state: 'running' });
    update('正在加载');
    for (let i = 1; i <= 20; i++) update('素材人群 ' + i + '/20');
    assert.deepEqual(messages, ['正在加载']);
    blocked.reject(new Error('Execution context was destroyed'));
    await new Promise(setImmediate);
    assert.deepEqual(messages, ['正在加载', '素材人群 20/20']);
    page.emit('close');
    update('已关闭');
    status.dispose();
    status.attach(page);
    update('已停止');
    assert.equal(messages.length, 2);
    assert.equal(page.listenerCount('domcontentloaded'), 0);
    assert.equal(page.listenerCount('close'), 0);
});
