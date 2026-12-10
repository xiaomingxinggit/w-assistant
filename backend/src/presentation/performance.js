const fs = require('node:fs/promises');
const path = require('node:path');

const pageRoot = path.join(__dirname, 'renderer', 'performance');
const scripts = new Set(['calculation.js', 'analysis.js', 'workspace.js']);
const libraries = new Map([
    ['xlsx.js', 'xlsx-js-style/dist/xlsx.bundle.js'],
    ['exceljs.js', 'exceljs/dist/exceljs.min.js'],
    ['echarts.js', 'echarts/dist/echarts.min.js']
]);

async function servePerformance(req, res, pathname) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const localHost = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(req.headers.host || '');
    const localAddress = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    if (!localHost || !localAddress) {
        res.writeHead(403).end();
        return;
    }
    if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' }).end();
        return;
    }
    if (['/performance', '/performance/', '/performance/options/options.html'].includes(pathname)) {
        res.writeHead(302, { Location: '/#performance' }).end();
        return;
    }

    const name = pathname.slice('/performance/'.length);
    const isStyle = name === 'workspace.css';
    if (!isStyle && !scripts.has(name) && !libraries.has(name)) {
        res.writeHead(404).end();
        return;
    }
    try {
        const file = libraries.has(name) ? require.resolve(libraries.get(name)) : path.join(pageRoot, name);
        const source = await fs.readFile(file);
        res.writeHead(200, {
            'Content-Type': isStyle ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
            'Cache-Control': 'no-cache'
        }).end(source);
    } catch {
        res.writeHead(500).end();
    }
}

module.exports = { servePerformance };
