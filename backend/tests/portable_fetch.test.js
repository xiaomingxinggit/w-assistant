const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { createPortableFetch } = require('../src/presentation/portable-fetch');

const latest = 'https://github.com/xiaomingxinggit/w-assistant/releases/latest';
const tag = 'https://github.com/xiaomingxinggit/w-assistant/releases/tag/v1.1.0';
const cdn = 'https://release-assets.githubusercontent.com/download';

function setup() {
    const requests = [];
    const fetch = createPortableFetch({
        request(options) {
            const request = Object.assign(new EventEmitter(), {
                options,
                followed: 0,
                cancelled: 0,
                end() {
                    // Electron's Writable side can close before response or redirect events.
                    this.emit('close');
                },
                abort() {
                    this.cancelled++;
                    this.incoming?.emit('aborted');
                },
                followRedirect() {
                    this.followed++;
                },
                respond(statusCode, headers = {}) {
                    this.incoming = Object.assign(new PassThrough(), { statusCode, headers });
                    this.emit('response', this.incoming);
                    return this.incoming;
                }
            });
            requests.push(request);
            return request;
        }
    });
    return { fetch, requests };
}

test('portable transport permits only credential-free HTTPS GitHub GET and HEAD requests', async () => {
    const { fetch, requests } = setup();
    for (const url of [
        'http://github.com/', 'https://github.com:4443/', 'https://user:password@github.com/',
        'https://github.com.example/', 'https://example.com/'
    ]) {
        await assert.rejects(fetch(url), /受信任/);
    }
    await assert.rejects(fetch(latest, { method: 'POST' }), /GET 和 HEAD/);
    const reason = new Error('pre-aborted');
    await assert.rejects(fetch(latest, { signal: AbortSignal.abort(reason) }), reason);
    assert.equal(requests.length, 0);
});

test('a manual HEAD returns Location without following or making a second request', async () => {
    const { fetch, requests } = setup();
    const pending = fetch(latest, { method: 'head', redirect: 'manual', headers: {
        Accept: 'text/html', Cookie: 'private', Authorization: 'private', Host: 'other.example'
    } });
    const [request] = requests;
    assert.equal(request.options.method, 'HEAD');
    assert.deepEqual(request.options.headers, { accept: 'text/html' });
    assert.equal(request.options.credentials, 'omit');
    request.emit('redirect', 302, 'HEAD', '/xiaomingxinggit/w-assistant/releases/tag/v1.1.0', {
        location: ['/xiaomingxinggit/w-assistant/releases/tag/v1.1.0'],
        'x-example': ['first', 'second']
    });
    const response = await pending;
    assert.equal(response.status, 302);
    assert.equal(response.url, latest);
    assert.equal(response.redirected, false);
    assert.equal(response.headers.get('location'), tag);
    assert.equal(response.headers.get('x-example'), 'first, second');
    assert.equal(response.body, null);
    assert.equal(request.followed, 0);
    assert.equal(request.cancelled, 1);
    assert.equal(requests.length, 1);
});

test('a followed HEAD keeps its method and reports the last trusted URL and exact length', async () => {
    const { fetch, requests } = setup();
    const pending = fetch(latest, { method: 'HEAD' });
    const [request] = requests;
    request.emit('redirect', 302, 'HEAD', tag, {});
    request.emit('redirect', 302, 'HEAD', cdn, {});
    request.respond(200, { 'content-length': ['79715904'] }).end();
    const response = await pending;
    assert.equal(response.status, 200);
    assert.equal(response.url, cdn);
    assert.equal(response.redirected, true);
    assert.equal(response.headers.get('content-length'), '79715904');
    assert.equal(response.body, null);
    assert.equal(request.followed, 2);
    assert.equal(request.cancelled, 0);
    assert.equal(requests.length, 1);
});

test('redirect policies reject untrusted destinations, method changes and excessive hops', async () => {
    for (const { redirect, url, method, message } of [
        { redirect: 'error', url: tag, method: 'HEAD', message: /不允许重定向/ },
        { redirect: 'manual', url: 'http://github.com/releases', method: 'HEAD', message: /受信任/ },
        { redirect: 'follow', url: 'https://example.com/file', method: 'HEAD', message: /受信任/ },
        { redirect: 'follow', url: cdn, method: 'GET', message: /重定向无效/ }
    ]) {
        const { fetch, requests } = setup();
        const pending = fetch(latest, { method: 'HEAD', redirect });
        const [request] = requests;
        request.emit('redirect', 302, method, url, {});
        await assert.rejects(pending, message);
        assert.equal(request.followed, 0);
        assert.equal(request.cancelled, 1);
    }
    const { fetch, requests } = setup();
    const pending = fetch(latest);
    const [request] = requests;
    for (let hop = 0; hop < 6; hop++) request.emit('redirect', 302, 'GET', cdn, {});
    await assert.rejects(pending, /重定向无效/);
    assert.equal(request.followed, 5);
    assert.equal(request.cancelled, 1);
});

test('returns GET headers before the streaming body finishes', async () => {
    const { fetch, requests } = setup();
    const pending = fetch(latest);
    const [request] = requests;
    const body = request.respond(404, { 'content-type': ['text/plain'] });
    const response = await pending;
    const reader = response.body.getReader();
    assert.equal(response.status, 404);
    assert.equal(response.url, latest);
    assert.equal(response.headers.get('content-type'), 'text/plain');
    body.write('first');
    const first = await reader.read();
    assert.equal(Buffer.from(first.value).toString(), 'first');
    body.end('second');
    const second = await reader.read();
    assert.equal(Buffer.from(second.value).toString(), 'second');
    assert.deepEqual(await reader.read(), { value: undefined, done: true });
    assert.equal(request.cancelled, 0);
});

test('aborts the request before response headers and errors the body after headers', async () => {
    const { fetch, requests } = setup();
    const before = new AbortController();
    const pending = fetch(latest, { signal: before.signal });
    const reason = new Error('user cancelled');
    before.abort(reason);
    await assert.rejects(pending, reason);
    assert.equal(requests[0].cancelled, 1);

    const after = new AbortController();
    const streamed = fetch(latest, { signal: after.signal });
    const request = requests[1];
    const incoming = request.respond(200);
    incoming.end('unread download');
    const response = await streamed;
    after.abort(reason);
    await assert.rejects(response.text(), reason);
    assert.equal(request.cancelled, 1);
});

test('cancelling a web response body cancels the underlying Electron request', async () => {
    const { fetch, requests } = setup();
    const pending = fetch(latest);
    const [request] = requests;
    const incoming = request.respond(200);
    const closed = new Promise((resolve) => incoming.once('close', resolve));
    const response = await pending;
    await response.body.cancel();
    await closed;
    assert.equal(request.cancelled, 1);
});
