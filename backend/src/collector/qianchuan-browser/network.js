const origin = 'https://qianchuan.jinritemai.com';
const paths = {
    material: '/ad/api/data/v1/common/statQuery',
    plans: '/ad/api/pmc/v1/uni-promotion/ad/list-required',
    planOptional: '/ad/api/pmc/v1/uni-promotion/ad/list-optional',
    summary: '/ad/api/pmc/v1/uni-promotion/ad/list-summary'
};
const allowedPaths = new Set(Object.values(paths));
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
    if (target.origin !== location.origin || ids.length > 1 || (ids.length && ids[0] !== account)) return { status: 0 };
    try {
        // A legacy userscript still watching options.body would archive associations before the plans finish.
        const result = await fetch(new Request(url, {
            method: 'POST', body, headers, mode: 'same-origin', credentials: 'same-origin',
            redirect: 'error', signal: AbortSignal.timeout(20000)
        }));
        return { status: result.status, response: await result.json().catch(() => null) };
    } catch {
        return { status: 0 };
    }
}

function observe(page, account, signal) {
    const records = [];
    const pending = new Set();
    let sequence = 0;
    let disposed = false;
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
                (body.aavid != null && String(body.aavid) !== account) || pending.has(JSON.stringify(body))) return;
        } catch { return; }

        const headers = Object.fromEntries(Object.entries(request.headers()).filter(([name]) =>
            ['content-type', 'accept', 'x-requested-with', 'x-csrftoken', 'x-csrf-token'].includes(name.toLowerCase())));
        const record = {
            path: input.pathname, url: input.href, pageUrl, account, body, sequence: ++sequence, startedAt: Date.now(),
            async replay(payload, reqFrom) {
                ensureCurrent();
                const url = reqFrom ? detailUrl(input, reqFrom) : input.href;
                const body = JSON.stringify(payload);
                pending.add(body);
                try {
                    const result = await page.evaluate(pageQuery, { url, headers, account, body }).catch(() => ({ status: 0 }));
                    ensureCurrent();
                    return result;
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
            return record;
        })();
    }
    page.on('request', capture);
    return {
        records,
        dispose() {
            disposed = true;
            page.off('request', capture);
        }
    };
}

module.exports = { ReportError, origin, paths, observe };
