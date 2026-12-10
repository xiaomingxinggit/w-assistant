const { Readable } = require('node:stream');

const updateHosts = new Set(['github.com', 'api.github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const noBodyStatuses = new Set([204, 205, 304]);
const maxRedirects = 5;

function trustedUrl(input, base) {
    const url = new URL(input, base);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !updateHosts.has(url.hostname)) {
        throw new Error('更新地址不属于受信任的 GitHub 主机');
    }
    url.hash = '';
    return url;
}

function makeResponse(url, status, rawHeaders, body = null, statusText = '', redirected = false) {
    const headers = new Headers();
    for (const [name, values] of Object.entries(rawHeaders)) {
        for (const value of Array.isArray(values) ? values : [values]) headers.append(name, value);
    }
    const response = new Response(body, { status, statusText, headers });
    Object.defineProperties(response, { url: { value: url.href }, redirected: { value: redirected } });
    return response;
}

function createPortableFetch(net) {
    return async (input, { method = 'GET', headers, redirect = 'follow', signal, body, cache } = {}) => {
        method = String(method).toUpperCase();
        if (!['GET', 'HEAD'].includes(method) || body != null) throw new TypeError('更新请求仅支持 GET 和 HEAD');
        if (!['manual', 'error', 'follow'].includes(redirect)) throw new TypeError('无效的更新请求跳转模式');
        signal?.throwIfAborted();
        let url = trustedUrl(input);
        let followed = 0;
        const requestHeaders = new Headers(headers);
        for (const name of ['authorization', 'proxy-authorization', 'cookie', 'cookie2', 'host']) requestHeaders.delete(name);

        return new Promise((resolve, reject) => {
            const request = net.request({
                url: url.href, method, headers: Object.fromEntries(requestHeaders),
                redirect: 'manual', credentials: 'omit', useSessionCookies: false, cache
            });
            let incoming;
            let cancelled = false;

            function cleanup() {
                signal?.removeEventListener('abort', onAbort);
            }

            function fail(error) {
                cleanup();
                if (incoming) incoming.destroy(error);
                else reject(error);
            }

            function cancel() {
                if (cancelled) return;
                cancelled = true;
                request.abort();
            }

            function onAbort() {
                fail(signal.reason);
                cancel();
            }

            request.on('error', fail);
            request.on('redirect', (status, nextMethod, location, rawHeaders) => {
                try {
                    if (redirect === 'error') throw new Error('更新请求不允许重定向');
                    const next = trustedUrl(location, url);
                    if (redirect === 'manual') {
                        const response = makeResponse(url, status, rawHeaders);
                        response.headers.set('location', next.href);
                        cleanup();
                        resolve(response);
                        cancel();
                        return;
                    }
                    if (followed >= maxRedirects || nextMethod !== method) throw new Error('更新请求的重定向无效');
                    followed++;
                    url = next;
                    // Electron requires followRedirect to run during this event.
                    request.followRedirect();
                } catch (error) {
                    fail(error);
                    cancel();
                }
            });
            request.once('response', (message) => {
                try {
                    const { statusCode, statusMessage, headers } = message;
                    let stream = null;
                    if (method !== 'HEAD' && !noBodyStatuses.has(statusCode)) {
                        incoming = message;
                        // Keep the Node stream's backpressure without a second download buffer.
                        stream = Readable.toWeb(message, { strategy: { highWaterMark: 0 } });
                        message.once('aborted', () => message.destroy(new Error('更新响应中断')));
                        message.once('end', cleanup);
                        message.once('close', () => {
                            cleanup();
                            if (!message.readableEnded) cancel();
                        });
                    }
                    const response = makeResponse(url, statusCode, headers, stream, statusMessage, followed > 0);
                    resolve(response);
                    if (!stream) {
                        cleanup();
                        message.resume();
                    }
                } catch (error) {
                    reject(error);
                    fail(error);
                    cancel();
                }
            });
            signal?.addEventListener('abort', onAbort, { once: true });
            try {
                signal?.throwIfAborted();
                request.end();
            } catch (error) {
                fail(error);
                cancel();
            }
        });
    };
}

module.exports = { createPortableFetch };
