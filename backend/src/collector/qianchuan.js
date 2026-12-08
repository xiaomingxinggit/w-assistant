const archiveKinds = new Set(['materials', 'products', 'associations']);
const maxSnapshotBytes = 32 * 1024 * 1024;
const qianchuanOrigin = 'https://qianchuan.jinritemai.com';
const privateField = /^(?:auth|authorization|(?:set)?cookies?|(?:request|response)?headers|credentials|sessionid|secureuid|secuid|verifyfp|fp|abogus|phone|phonenumber|email|adcreatorinfo|creatoruserid|apikey|accesskey|secretkey|proto|prototype|constructor|[a-z0-9]*(?:token|password|secret|signature))$/i;
const link = /(?:https?:(?:\\?\/){2}|\/\/\w|https?%3a%2f%2f|data:(?:image|audio|video)\/)[^\s<>"']+/gi;

function writeJson(res, status, payload) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(payload));
}

function isDate(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const value = new Date(`${date}T00:00:00.000Z`);
    return Number.isFinite(value.valueOf()) && value.toISOString().slice(0, 10) === date;
}

function isText(value) {
    return typeof value === 'string' && value.trim() !== '' && value.length <= 128 && !/[\u0000-\u001f\u007f]/.test(value);
}

function captureTime(value) {
    const timestamp = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Date.parse(value);
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : '';
}

function cleanBusinessData(value, depth = 0) {
    if (depth > 24) throw new Error('Qianchuan snapshot is nested too deeply');
    if (Array.isArray(value)) return value.map(item => cleanBusinessData(item, depth + 1));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value)
            .filter(([key]) => !privateField.test(key.replace(/[^a-zA-Z0-9]/g, '')))
            .map(([key, item]) => [key, cleanBusinessData(item, depth + 1)]));
    }
    if (typeof value !== 'string') return value;
    if (/^\s*[[{]/.test(value)) {
        let embedded;
        try { embedded = JSON.parse(value); } catch {}
        if (embedded) return JSON.stringify(cleanBusinessData(embedded, depth + 1));
    }
    return value.replace(link, '〔链接已省略〕');
}

function parseSnapshot(payload) {
    const { shop, date, kind, collectedAt, data } = payload || {};
    const timestamp = captureTime(collectedAt);
    if (!isText(shop) || !isDate(date) || !archiveKinds.has(kind) || !timestamp ||
        !data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Invalid Qianchuan snapshot');
    }
    if (kind === 'products') {
        if (!Array.isArray(data.products) && !Array.isArray(data.allProducts)) throw new Error('Invalid product snapshot');
    } else if (kind === 'materials' && Array.isArray(data.rows)) {
        if (!isDate(data.startDate) || !isDate(data.endDate) || data.startDate > data.endDate || data.endDate > date) {
            throw new Error('Invalid material snapshot date range');
        }
    } else {
        if (!Array.isArray(data.items) || data.items.some(item => !isText(item?.id))) {
            throw new Error('Invalid material snapshot');
        }
        if (kind === 'associations' && data.items.some(item =>
            !isDate(item.startDate) || !isDate(item.endDate) || item.startDate > item.endDate || item.endDate > date || !Array.isArray(item.associatedProducts))) {
            throw new Error('Invalid association snapshot');
        }
    }
    const business = cleanBusinessData(data);
    if (kind === 'associations') {
        for (const item of business.items) item.collectedAt = captureTime(item.collectedAt) || timestamp;
    }
    return { shop, date, kind, collectedAt: timestamp, data: business };
}

async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxSnapshotBytes) {
            const error = new Error('Qianchuan snapshot is too large');
            error.status = 413;
            throw error;
        }
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function handleQianchuanRequest(req, res, url, store) {
    const { host = '', origin } = req.headers;
    const allowedHost = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host);
    const localAddress = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    const sameOrigin = origin === `http://${host}`;
    const script = req.method === 'POST' && (origin === qianchuanOrigin || /^(chrome|moz)-extension:\/\/[a-z0-9-]+$/i.test(origin || ''));
    const fetchSite = req.headers['sec-fetch-site'];
    const dashboardClear = sameOrigin && (fetchSite === undefined || fetchSite === 'same-origin');
    if (!allowedHost || !localAddress || (origin !== undefined && !sameOrigin && !script) ||
        (req.method === 'DELETE' && !dashboardClear)) {
        writeJson(res, 403, { error: 'Qianchuan data is available on the local collector only' });
        return;
    }

    res.setHeader('Allow', 'GET, POST, DELETE');
    if (req.method === 'GET') {
        const date = url.searchParams.get('date');
        const shop = url.searchParams.get('shop');
        if ((date !== null && !isDate(date)) || (shop !== null && !isText(shop))) {
            writeJson(res, 400, { error: 'Invalid Qianchuan snapshot filter' });
            return;
        }
        try {
            writeJson(res, 200, { snapshots: store.list({ date, shop }) });
        } catch {
            writeJson(res, 500, { error: 'Could not read Qianchuan snapshots' });
        }
    } else if (req.method === 'POST') {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
            writeJson(res, 415, { error: 'Qianchuan snapshots require application/json' });
            return;
        }
        if (Number(req.headers['content-length']) > maxSnapshotBytes) {
            writeJson(res, 413, { error: 'Qianchuan snapshot is too large' });
            return;
        }
        const clearRevision = store.clearRevision;
        let snapshot;
        try {
            snapshot = parseSnapshot(await readJson(req));
        } catch (error) {
            writeJson(res, error.status || 400, { error: error.status === 413 ? error.message : 'Invalid Qianchuan snapshot' });
            return;
        }
        if (clearRevision !== store.clearRevision) {
            writeJson(res, 409, { error: 'Qianchuan snapshots were cleared while this request was uploading' });
            return;
        }
        try {
            writeJson(res, 200, { status: 'ok', saved: store.save(snapshot) });
        } catch {
            writeJson(res, 500, { error: 'Could not save Qianchuan snapshot' });
        }
    } else if (req.method === 'DELETE') {
        try {
            const deleted = store.clear();
            writeJson(res, 200, deleted === null ? { status: 'ok' } : { status: 'ok', deleted });
        } catch {
            writeJson(res, 500, { error: 'Could not clear Qianchuan snapshots' });
        }
    } else {
        writeJson(res, 405, { error: 'Method not allowed' });
    }
}

module.exports = { handleQianchuanRequest };
