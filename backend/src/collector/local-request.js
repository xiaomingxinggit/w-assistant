const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const loopbackHost = /^(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i;

function localRequestOrigin(req, pathname) {
    const { host = '' } = req.headers;
    const match = loopbackHost.exec(host);
    if (!match || Number(match[2] ?? 80) !== req.socket.localPort || !loopbackAddresses.has(req.socket.remoteAddress)
        || req.url.split('?')[0] !== pathname
        || Object.keys(req.headers).some(key => key === 'forwarded' || key.startsWith('x-forwarded-'))) return null;
    return new URL('http://' + host).origin;
}

function hasDashboardOrigin(req, localOrigin, requireOrigin) {
    if (!localOrigin) return false;
    const { origin, 'sec-fetch-site': site } = req.headers;
    if (requireOrigin) return origin === localOrigin && (site === undefined || site === 'same-origin');
    return (origin === undefined || origin === localOrigin) && (site === undefined || site === 'same-origin' || site === 'none');
}

module.exports = { localRequestOrigin, hasDashboardOrigin };
