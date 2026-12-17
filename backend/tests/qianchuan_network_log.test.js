const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const { observe, origin, paths } = require('../src/collector/qianchuan-browser/network');

function fixture(t, log) {
    const entries = [];
    const page = new EventEmitter();
    page.mainFrame = () => page;
    page.url = () => origin + '/report?aavid=secret';
    const listener = observe(page, 'secret', undefined, log || ((event, fields) => entries.push({ event, ...fields })));
    t.after(() => listener.dispose());
    const request = (body, overrides) => ({
        frame: () => page, method: () => 'POST', postDataJSON: () => body,
        url: () => origin + paths.material + '?aavid=secret&token=secret',
        headers: () => ({ cookie: 'secret', 'x-csrftoken': 'secret' }),
        response: async () => ({ status: () => 200, json: async () => ({ status_code: '0', data: 'secret' }) }),
        ...overrides
    });
    const emit = (body, overrides) => page.emit('request', request(body, overrides));
    function evaluate(sandbox) {
        page.evaluate = async (fn, arg) => vm.runInNewContext('(' + fn + ')(arg)', {
            arg, location: new URL(page.url()), Request, Blob, URL, AbortSignal, ...sandbox
        });
    }
    emit({ Params: { PageParams: { Page: '3' } }, private: 'secret' });
    return { page, listener, record: listener.records[0], entries, evaluate, emit, request };
}

test('报表请求只记录白名单路径、来源、分页、耗时、HTTP 状态与数值业务码', async t => {
    const { record, entries, evaluate, emit } = fixture(t);
    await record.done;
    emit({}, { url: () => origin + '/secret' });
    evaluate({ fetch: async () => Response.json({ status_code: '4001', error: 'secret' }, { status: 403 }) });
    const result = await record.replay({ PageParams: { Offset: '100' }, private: 'secret' });
    assert.equal(result.status, 403);
    assert.equal(result.response.error, 'secret');
    for (const entry of entries) {
        assert.ok(Number.isInteger(entry.durationMs) && entry.durationMs >= 0);
        delete entry.durationMs;
    }
    assert.deepEqual(entries, [
        { event: 'query', path: paths.material, source: 'page', status: 200, code: 0, page: 3 },
        { event: 'query', path: paths.material, source: 'replay', status: 403, code: 4001, offset: 100 }
    ]);
});

test('无响应区分超时、请求构造、网络、页面执行和账户变化，未向日志传递原始异常', async t => {
    const { page, record, entries, evaluate } = fixture(t);
    await record.done;
    const attempt = async reason => {
        assert.equal((await record.replay({})).status, 0);
        assert.equal(entries.at(-1).reason, reason);
    };
    let deadline;
    evaluate({ AbortSignal: { timeout(ms) { deadline = ms; return new AbortController().signal; } },
        fetch: async () => { throw new DOMException('secret', 'TimeoutError'); } });
    await attempt('timeout');
    assert.equal(deadline, 20000);
    evaluate({ Blob: class { constructor() { throw new Error('secret'); } } });
    await attempt('request_build_failed');
    evaluate({ fetch: async () => { throw new TypeError('secret'); } });
    await attempt('fetch_failed');
    evaluate({ location: new URL(origin + '/?aavid=other') });
    await attempt('account_mismatch');
    evaluate({ location: new URL('https://other.example') });
    await attempt('origin_mismatch');
    for (const [message, reason] of [
        ['Execution context was destroyed', 'context_destroyed'],
        ['Target page, context or browser has been closed', 'page_closed'],
        ['other', 'evaluate_failed']
    ]) {
        page.evaluate = async () => { throw new Error(message + ' secret'); };
        await attempt(reason);
    }
    assert.doesNotMatch(JSON.stringify(entries), /secret|https:/);
});

test('原生请求和重放请求记录 Chrome 网络错误，重放不产生重复模板，停止监听后不再记录', async t => {
    const { page, record, entries, listener, evaluate, request, emit } = fixture(t);
    await record.done;
    emit({}, { response: async () => null, failure: () => ({ errorText: 'net::ERR_CONNECTION_RESET' }) });
    await listener.records.at(-1).done;
    assert.equal(entries.at(-1).networkError, 'net::ERR_CONNECTION_RESET');
    evaluate({ fetch: async (input, options) => {
        const req = new Request(input, options);
        const failed = request(await req.json(), { failure: () => ({ errorText: 'net::ERR_BLOCKED_BY_CLIENT.Inspector' }) });
        page.emit('request', failed);
        page.emit('requestfailed', failed);
        throw new TypeError('secret');
    } });
    await record.replay({ private: 'secret' });
    assert.equal(listener.records.length, 2);
    assert.equal(entries.length, 3);
    assert.equal(entries.at(-1).source, 'replay');
    assert.equal(entries.at(-1).networkError, 'net::ERR_BLOCKED_BY_CLIENT');
    for (const errorText of ['net::ERR_FAILED https://secret', 'net::ERR_PRIVATE_SECRET']) {
        emit({}, { response: async () => null, failure: () => ({ errorText }) });
        await listener.records.at(-1).done;
    }
    assert.doesNotMatch(JSON.stringify(entries), /secret/i);
    listener.dispose();
    assert.equal(page.listenerCount('requestfailed'), 0);
});

test('迟到的网络事件只补记一次，非 JSON 响应保留原 HTTP 状态', async t => {
    const { page, record, entries, request, evaluate } = fixture(t);
    await record.done;
    let failure;
    const late = request({ PageParams: { Offset: 200 } }, { failure: () => failure });
    evaluate({ fetch: async () => {
        page.emit('request', late);
        throw new TypeError('secret');
    } });
    await record.replay(late.postDataJSON());
    assert.equal(entries.at(-1).reason, 'fetch_failed');
    failure = { errorText: 'net::ERR_PROXY_CONNECTION_FAILED' };
    page.emit('requestfailed', late);
    page.emit('requestfailed', late);
    assert.equal(entries.length, 3);
    assert.equal(entries.at(-1).event, 'request_failed');
    assert.equal(entries.at(-1).offset, 200);
    assert.equal(entries.at(-1).networkError, failure.errorText);
    evaluate({ fetch: async () => new Response('secret', { status: 502 }) });
    const result = await record.replay({});
    assert.equal(result.status, 502);
    assert.equal(result.response, null);
    assert.equal(entries.at(-1).reason, 'invalid_json');
    assert.doesNotMatch(JSON.stringify(entries), /secret/i);
});

test('日志写入失败不会影响报表结果和监听释放', async t => {
    const { record, evaluate } = fixture(t, () => { throw new Error('disk full'); });
    await record.done;
    evaluate({ fetch: async () => Response.json({ data: 'ok' }) });
    assert.equal((await record.replay({})).response.data, 'ok');
});

test('报表结束时立即释放页面监听，仍能诊断已发出的请求', async t => {
    const { page, record, entries, request, evaluate, listener } = fixture(t);
    await record.done;
    let failure;
    const pending = Promise.withResolvers();
    const late = request({ PageParams: { Page: 2 } }, {
        response: () => pending.promise, failure: () => failure
    });
    evaluate({ fetch: async () => {
        page.emit('request', late);
        throw new TypeError('fetch failed');
    } });
    await record.replay(late.postDataJSON());
    listener.dispose();
    assert.equal(page.listenerCount('requestfailed'), 0);
    failure = { errorText: 'net::ERR_CONNECTION_CLOSED' };
    pending.resolve(null);
    await new Promise(setImmediate);
    assert.equal(entries.at(-1).networkError, failure.errorText);
    assert.equal(entries.at(-1).page, 2);
});
