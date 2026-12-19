const archiveKinds = new Set(['materials', 'products', 'associations']);
const maxProductSnapshotBytes = 64 * 1024 * 1024;
const maxLivePerformanceBytes = 32 * 1024 * 1024;
const livePerformanceMaxDays = 32;
const millisecondsPerDay = 86400000;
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

function isLivePerformanceRange(startDate, endDate) {
    return isDate(startDate) && isDate(endDate) && startDate <= endDate &&
        Date.parse(endDate) - Date.parse(startDate) < livePerformanceMaxDays * millisecondsPerDay;
}

function parseLivePerformance(payload) {
    const { shop, date, collectedAt, data } = payload || {};
    const timestamp = captureTime(collectedAt);
    const { startDate, endDate, rows } = data || {};
    if (!isText(shop) || !isDate(date) || !timestamp || !isLivePerformanceRange(startDate, endDate)
        || !Array.isArray(rows) || rows.length > livePerformanceMaxDays * 24) {
        throw new Error('Invalid live performance snapshot');
    }
    const hours = new Set();
    const hourlyRows = rows.map(row => {
        const { date, time, cost, gmv, refundRate1h } = row || {};
        const hour = `${date}|${time}`;
        if (!isDate(date) || date < startDate || date > endDate || typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):00:00$/.test(time)
            || hours.has(hour) || ![cost, gmv, refundRate1h].every(value => Number.isFinite(value) && value >= 0) || refundRate1h > 1) {
            throw new Error('Invalid live performance row');
        }
        hours.add(hour);
        return { date, time, cost, gmv, refundRate1h };
    });
    hourlyRows.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
    return { shop, date, collectedAt: timestamp, data: { startDate, endDate, rows: hourlyRows } };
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

async function readJson(req, maxBytes) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBytes) {
            const error = new Error('Qianchuan snapshot is too large');
            error.status = 413;
            throw error;
        }
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function isLocalQianchuanRequest(req) {
    const { host = '', origin } = req.headers;
    const allowedHost = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host);
    const localAddress = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    const script = req.method === 'POST' && (origin === qianchuanOrigin || /^(chrome|moz)-extension:\/\/[a-z0-9-]+$/i.test(origin || ''));
    return allowedHost && localAddress && (origin === undefined || origin === `http://${host}` || script);
}

function isJsonSnapshotRequest(req, res, maxBytes) {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        writeJson(res, 415, { error: 'Qianchuan snapshots require application/json' });
        return false;
    }
    if (Number(req.headers['content-length']) > maxBytes) {
        writeJson(res, 413, { error: 'Qianchuan snapshot is too large' });
        return false;
    }
    return true;
}

async function handleQianchuanRequest(req, res, url, store, beforeClear, onSaved) {
    const { host = '', origin } = req.headers;
    const fetchSite = req.headers['sec-fetch-site'];
    const dashboardClear = origin === `http://${host}` && (fetchSite === undefined || fetchSite === 'same-origin');
    if (!isLocalQianchuanRequest(req) || (req.method === 'DELETE' && !dashboardClear)) {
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
        if (!isJsonSnapshotRequest(req, res, maxProductSnapshotBytes)) return;
        const clearRevision = store.clearRevision;
        let snapshot;
        try {
            snapshot = parseSnapshot(await readJson(req, maxProductSnapshotBytes));
        } catch (error) {
            writeJson(res, error.status || 400, { error: error.status === 413 ? error.message : 'Invalid Qianchuan snapshot' });
            return;
        }
        if (clearRevision !== store.clearRevision) {
            writeJson(res, 409, { error: 'Qianchuan snapshots were cleared while this request was uploading' });
            return;
        }
        try {
            const saved = store.save(snapshot);
            if (saved) onSaved?.(snapshot.date);
            writeJson(res, 200, { status: 'ok', saved });
        } catch {
            writeJson(res, 500, { error: 'Could not save Qianchuan snapshot' });
        }
    } else if (req.method === 'DELETE') {
        try {
            beforeClear?.();
            const deleted = store.clear();
            writeJson(res, 200, deleted === null ? { status: 'ok' } : { status: 'ok', deleted });
        } catch {
            writeJson(res, 500, { error: 'Could not clear Qianchuan snapshots' });
        }
    } else {
        writeJson(res, 405, { error: 'Method not allowed' });
    }
}

async function handleLivePerformanceRequest(req, res, url, store, onSaved) {
    if (!isLocalQianchuanRequest(req)) {
        writeJson(res, 403, { error: 'Qianchuan data is available on the local collector only' });
        return;
    }

    res.setHeader('Allow', 'GET, POST');
    if (req.method === 'GET') {
        const date = url.searchParams.get('date');
        const shop = url.searchParams.get('shop');
        const startDate = url.searchParams.get('startDate');
        const endDate = url.searchParams.get('endDate');
        if ([date, startDate, endDate].some(value => value !== null && !isDate(value)) || (shop !== null && !isText(shop))
            || (startDate && endDate && !isLivePerformanceRange(startDate, endDate))) {
            writeJson(res, 400, { error: 'Invalid live performance filter' });
            return;
        }
        try {
            writeJson(res, 200, { snapshots: store.list({ date, shop, startDate, endDate }) });
        } catch {
            writeJson(res, 500, { error: 'Could not read live performance snapshots' });
        }
    } else if (req.method === 'POST') {
        if (!isJsonSnapshotRequest(req, res, maxLivePerformanceBytes)) return;
        let snapshot;
        try {
            snapshot = parseLivePerformance(await readJson(req, maxLivePerformanceBytes));
        } catch (error) {
            writeJson(res, error.status || 400, { error: error.status === 413 ? error.message : 'Invalid live performance snapshot' });
            return;
        }
        try {
            const result = store.save(snapshot);
            if (result.saved) onSaved?.();
            writeJson(res, 200, { status: 'ok', ...result });
        } catch {
            writeJson(res, 500, { error: 'Could not save live performance snapshot' });
        }
    } else {
        writeJson(res, 405, { error: 'Method not allowed' });
    }
}

module.exports = { handleQianchuanRequest, handleLivePerformanceRequest, parseSnapshot, parseLivePerformance, cleanBusinessData, isDate, isLivePerformanceRange };
