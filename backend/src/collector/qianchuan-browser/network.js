const origin = 'https://qianchuan.jinritemai.com';
const paths = {
    material: '/ad/api/data/v1/common/statQuery',
    plans: '/ad/api/pmc/v1/uni-promotion/ad/list-required',
    planOptional: '/ad/api/pmc/v1/uni-promotion/ad/list-optional',
    summary: '/ad/api/pmc/v1/uni-promotion/ad/list-summary'
};
const allowedPaths = new Set(Object.values(paths));
const reasons = new Set([
    'origin_mismatch', 'account_mismatch', 'request_build_failed', 'timeout', 'fetch_failed',
    'page_closed', 'context_destroyed', 'evaluate_failed', 'invalid_json'
]);
const networkErrors = new Set([
    'ABORTED', 'FAILED', 'TIMED_OUT', 'BLOCKED_BY_CLIENT', 'BLOCKED_BY_ADMINISTRATOR', 'BLOCKED_BY_RESPONSE',
    'NETWORK_CHANGED', 'NETWORK_ACCESS_DENIED', 'INTERNET_DISCONNECTED', 'NAME_NOT_RESOLVED', 'ADDRESS_UNREACHABLE',
    'CONNECTION_RESET', 'CONNECTION_ABORTED', 'CONNECTION_REFUSED', 'CONNECTION_TIMED_OUT', 'CONNECTION_CLOSED',
    'CONNECTION_FAILED', 'PROXY_CONNECTION_FAILED', 'TUNNEL_CONNECTION_FAILED', 'TOO_MANY_REDIRECTS',
    'CERT_AUTHORITY_INVALID', 'CERT_COMMON_NAME_INVALID', 'CERT_DATE_INVALID', 'SSL_PROTOCOL_ERROR',
    'HTTP2_PROTOCOL_ERROR', 'QUIC_PROTOCOL_ERROR', 'EMPTY_RESPONSE', 'CONTENT_DECODING_FAILED'
].map(code => 'net::ERR_' + code));
class ReportError extends Error {}

function matchesAccount(url, account) {
    const ids = url.searchParams.getAll('aavid');
    return url.origin === origin && !url.username && !url.password &&
        (ids.length === 0 || (ids.length === 1 && ids[0] === account));
}

function detailUrl(input, reqFrom) {
    const url = new URL(input.pathname, origin);
    for (const key of ['aavid', 'gfversion']) {
        if (input.searchParams.has(key)) url.searchParams.set(key, input.searchParams.get(key));
    }
    url.searchParams.set('reqFrom', reqFrom);
    return url.href;
}

async function pageQuery({ url, headers, account, body }) {
    const target = new URL(url);
    const ids = new URL(location.href).searchParams.getAll('aavid');
    if (target.origin !== location.origin) return { status: 0, reason: 'origin_mismatch' };
    if (ids.length > 1 || (ids.length && ids[0] !== account)) return { status: 0, reason: 'account_mismatch' };
    let options, result;
    try {
        // Extensions may consume a Request before forwarding it. A reusable Blob also keeps
        // legacy userscripts from parsing options.body and archiving associations too early.
        options = {
            method: 'POST', body: new Blob([body], { type: 'application/json' }), headers,
            mode: 'same-origin', credentials: 'same-origin',
            redirect: 'error', signal: AbortSignal.timeout(20000)
        };
        result = await fetch(url, options);
        return { status: result.status, response: await result.json() };
    } catch (error) {
        const timeout = error?.name === 'TimeoutError' || options?.signal.aborted;
        if (result) return { status: result.status, response: null, reason: timeout ? 'timeout' : 'invalid_json' };
        return { status: 0, reason: !options ? 'request_build_failed' : timeout ? 'timeout' : 'fetch_failed' };
    }
}

function evaluationFailure(error) {
    if (/Target .*closed|Page closed/i.test(error?.message)) return 'page_closed';
    if (/Execution context was destroyed|Cannot find context with specified id/i.test(error?.message)) return 'context_destroyed';
    return 'evaluate_failed';
}

function networkError(request) {
    const code = request?.failure?.()?.errorText;
    if (code === 'net::ERR_BLOCKED_BY_CLIENT.Inspector') return 'net::ERR_BLOCKED_BY_CLIENT';
    if (networkErrors.has(code)) return code;
}

function observe(page, account, signal, log) {
    const records = [];
    const pending = new Map();
    const lateFailures = new WeakMap();
    let sequence = 0;
    let disposed = false;
    function query(source, path, body, startedAt, result, request) {
        if (!log) return;
        try {
            const { response, reason } = result;
            const status = Number.isInteger(result.status) && result.status >= 100 && result.status <= 599 ? result.status : 0;
            const fields = { source, path, status, durationMs: Math.max(0, Date.now() - startedAt) };
            const code = response?.status_code ?? response?.code ?? response?.BaseResp?.StatusCode ?? response?.data?.BaseResp?.StatusCode;
            const params = body.Params?.PageParams ?? body.PageParams;
            if (/^-?\d{1,9}$/.test(code)) fields.code = Number(code);
            if (/^\d{1,8}$/.test(params?.Page)) fields.page = Number(params.Page);
            if (/^\d{1,8}$/.test(params?.Offset)) fields.offset = Number(params.Offset);
            if (reasons.has(reason)) fields.reason = reason;
            else if (!status) fields.reason = 'no_response';
            else if (response == null) fields.reason = 'invalid_json';
            if (request && !status) {
                const error = networkError(request);
                if (error) fields.networkError = error;
                else if (source === 'replay') lateFailures.set(request, fields);
            }
            log('query', fields);
            // 报表退出会移除页面监听，已发出的请求仍可能稍后才返回错误。
            if (request && lateFailures.has(request)) {
                void request.response().then(() => failed(request), () => failed(request));
            }
        } catch {}
    }
    // Chromium 可能在 page.evaluate 返回后才报告网络错误。
    function failed(request) {
        const fields = lateFailures.get(request);
        if (!fields) return;
        try {
            const error = networkError(request);
            if (!error) return;
            lateFailures.delete(request);
            log('request_failed', { ...fields, networkError: error });
        } catch {}
    }
    function ensureCurrent() {
        signal?.throwIfAborted();
        if (disposed || page.isClosed?.() || !matchesAccount(new URL(page.url()), account)) {
            throw new ReportError('千川页面或账户已切换，请确认后继续');
        }
    }
    function capture(request) {
        if (disposed || signal?.aborted || request.method() !== 'POST') return;
        let input, body, pageUrl;
        try {
            if (request.frame() !== page.mainFrame()) return;
            input = new URL(request.url());
            if (!allowedPaths.has(input.pathname) || !matchesAccount(input, account)) return;
            pageUrl = page.url();
            if (!matchesAccount(new URL(pageUrl), account)) return;
            body = request.postDataJSON();
            if (!body || typeof body !== 'object' || Array.isArray(body) ||
                (body.aavid != null && String(body.aavid) !== account)) return;
            const replay = pending.get(JSON.stringify(body));
            if (replay) {
                replay.request = request;
                return;
            }
        } catch { return; }

        const headers = Object.fromEntries(Object.entries(request.headers()).filter(([name]) =>
            ['content-type', 'accept', 'x-requested-with', 'x-csrftoken', 'x-csrf-token'].includes(name.toLowerCase())));
        const record = {
            path: input.pathname, url: input.href, pageUrl, account, body, sequence: ++sequence, startedAt: Date.now(),
            async replay(payload, reqFrom) {
                ensureCurrent();
                const url = reqFrom ? detailUrl(input, reqFrom) : input.href;
                const body = JSON.stringify(payload);
                const startedAt = Date.now();
                const active = {};
                pending.set(body, active);
                try {
                    const result = await page.evaluate(pageQuery, { url, headers, account, body })
                        .catch(error => ({ status: 0, reason: evaluationFailure(error) }));
                    query('replay', input.pathname, payload, startedAt, result, active.request);
                    ensureCurrent();
                    if (!result.reason) return result;
                    const { reason, ...report } = result;
                    return report;
                } finally {
                    pending.delete(body);
                }
            }
        };
        records.push(record);
        if (records.length > 100) records.shift();
        record.done = (async () => {
            try {
                const response = await request.response();
                record.response = await response.json().catch(() => null);
                record.status = response.status();
            } catch {
                record.status = 0;
            }
            query('page', input.pathname, body, record.startedAt, record, request);
            return record;
        })();
    }
    page.on('request', capture);
    if (log) page.on('requestfailed', failed);
    return {
        records,
        dispose() {
            disposed = true;
            page.off('request', capture);
            if (log) page.off('requestfailed', failed);
        }
    };
}

module.exports = { ReportError, origin, paths, observe };
