const { localRequestOrigin, hasDashboardOrigin } = require('../local-request');
const { ReportError } = require('./network');
const { Busy } = require('../browser-operations');
const { readSavedRoster } = require('../dingtalk-roster');
const { parseRanking, rankingCsv } = require('../industry/report');

const settings = '/api/settings/playwright';
const setupPath = '/api/control/browser-setup';
const collection = '/api/qianchuan/collection';
const feishu = '/api/feishu/sync';
const archive = '/api/feishu/live';
const rankings = '/api/industry/collection';
const reports = '/api/industry/reports';

const privateHeaders = {
    'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff'
};

function respond(res, status, body) {
    res.writeHead(status, {
        ...privateHeaders,
        'Content-Type': 'application/json; charset=utf-8'
    });
    res.end(JSON.stringify(body));
}

function serveReport(res, pathname, archive) {
    if (pathname === reports) {
        const items = archive.list().map(item => {
            if (item.kind === 'product' && item.board === undefined) return { ...item, board: '商品卡榜' };
            if (item.kind === 'merchant' && item.carrier === undefined) return { ...item, carrier: '商品卡' };
            return item;
        });
        return respond(res, 200, { reports: items });
    }
    const match = /^\/([a-f0-9-]{36})(?:\/(csv|json))?$/.exec(pathname.slice(reports.length));
    const entry = match && archive.read(match[1]);
    if (!entry) return respond(res, 404, { error: '未找到该榜单' });
    const report = parseRanking(entry);
    const format = match[2];
    if (!format) return respond(res, 200, { id: entry.id, ...report });
    const file = ['ranking', report.kind, report.from, report.to, entry.id.slice(0, 8)].join('_') + '.' + format;
    const download = file.replace(report.kind, report.board ?? '商家榜_' + report.carrier);
    const csv = format === 'csv';
    const content = csv ? rankingCsv(report) : JSON.stringify(report, null, 2);
    res.writeHead(200, {
        ...privateHeaders,
        'Content-Type': (csv ? 'text/csv' : 'application/json') + '; charset=utf-8',
        'Content-Disposition': 'attachment; filename="' + file + '"; filename*=UTF-8\'\'' + encodeURIComponent(download)
    });
    res.end(content);
}

async function read(req) {
    let bytes = 0;
    const chunks = [];
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > 4096) throw new ReportError('请求内容过长');
        chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ReportError('请使用有效的 JSON 对象');
    return body;
}

async function openInstallPages({ kind, browser, ...extra }, open) {
    let targets;
    if (kind === 'userscript' && browser === undefined) targets = ['chrome', 'edge', 'firefox'];
    if (kind === 'playwright' && ['chrome', 'edge'].includes(browser)) targets = [browser];
    if (!targets || Object.keys(extra).length) throw new ReportError('安装目标无效');
    const results = await Promise.allSettled(targets.map(async id => open(id, kind)));
    return { failed: targets.filter((_, index) => results[index].status === 'rejected') };
}

async function handleBrowserRequest(req, res, pathname, { browser, browserSetup, collection: tasks, industry, feishuSync, liveArchive }) {
    const send = (status, body) => respond(res, status, body);
    if (!browser) return send(404, { error: '当前服务未启用浏览器采集' });
    const origin = localRequestOrigin(req, pathname);
    if (!hasDashboardOrigin(req, origin, req.method !== 'GET')) return send(403, { error: '仅允许从本机总控访问' });
    if (req.url !== pathname) return send(400, { error: '此操作不支持网址参数' });
    try {
        if (pathname.startsWith('/api/feishu/')) await feishuSync.prepare();
        if (req.method === 'GET') {
            if (pathname === feishu) return send(200, await feishuSync.view());
            if (pathname === archive) return send(200, await liveArchive.view());
            if (pathname === feishu + '/workbook' || pathname === feishu + '/records') {
                const bytes = await feishuSync.preview();
                if (!bytes) return res.writeHead(204, privateHeaders).end();
                if (pathname.endsWith('/records')) {
                    const { rosterRecords } = require('../feishu-roster');
                    return send(200, rosterRecords(bytes));
                }
                res.writeHead(200, {
                    ...privateHeaders,
                    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                });
                return res.end(bytes);
            }
            if (pathname === setupPath) return send(200, browser.embedded ? { embedded: true } : await browserSetup.check());
            if (pathname === settings) return send(200, await browser.settings.view());
            if (pathname === collection) return send(200, tasks.view());
            if (pathname === collection + '/schedule') {
                const task = tasks.view();
                const saved = await readSavedRoster(tasks.store.dataDir, { job: task.roster === 'synced' ? task.job : undefined });
                if (!saved) return res.writeHead(204, privateHeaders).end();
                if (!saved.sheets.length) return send(409, { error: '排班日期与采集区间不符' });
                res.writeHead(200, {
                    ...privateHeaders,
                    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    'X-Roster-Sheet': encodeURIComponent(saved.sheets[0])
                });
                return res.end(saved.bytes);
            }
            if (pathname === rankings) return send(200, industry.view());
            if (pathname === reports || pathname.startsWith(reports + '/')) return serveReport(res, pathname, industry.reports);
        }
        if (!(req.method === 'PATCH' && pathname === settings) && req.method !== 'POST') {
            return send(405, { error: '请求方式无效' });
        }
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
            return send(415, { error: '请使用 JSON' });
        }
        const body = await read(req);
        if (pathname === feishu + '/connect') return send(200, await feishuSync.connect.run(body));
        if (pathname === feishu + '/setup') return send(200, await feishuSync.setup.run(body));
        if (pathname === archive + '/start') return send(200, await liveArchive.start(body));
        if (pathname === archive + '/stop' || pathname === archive + '/resume') {
            if (Object.keys(body).length !== 1 || typeof body.id !== 'string') throw new ReportError('任务编号无效');
            return send(200, await (pathname.endsWith('/stop') ? liveArchive.stop(body.id) : liveArchive.resume(body.id)));
        }
        if (pathname === feishu + '/start' || pathname === feishu + '/retry') {
            if (Object.keys(body).length) throw new ReportError('同步排班无需参数');
            return send(200, await feishuSync.start(pathname.endsWith('/retry')));
        }
        if (pathname === feishu + '/stop') {
            if (Object.keys(body).length !== 1 || typeof body.id !== 'string') throw new ReportError('任务编号无效');
            return send(200, await feishuSync.stop(body.id));
        }
        if (pathname === setupPath && browser.embedded) throw new ReportError('内置浏览器无需安装扩展');
        if (pathname === setupPath) return send(200, await openInstallPages(body, browserSetup.open));
        if (pathname === settings && req.method === 'PATCH') return send(200, await browser.configure(body, false));
        if (pathname === settings + '/test') {
            if (Object.keys(body).length) throw new ReportError('测试连接无需参数');
            return send(200, await browser.configure(body, true));
        }
        if (pathname === rankings + '/start') return send(200, industry.start(body));
        if (pathname === collection + '/start') return send(200, tasks.start(body));
        if (pathname === collection + '/resume' && body.manualRoster === true) {
            if (Object.keys(body).length !== 2 || typeof body.id !== 'string') throw new ReportError('任务编号无效');
            return send(200, tasks.resume(body.id, true));
        }
        if (pathname === collection + '/resume' || pathname === collection + '/stop' || pathname === rankings + '/stop') {
            if (Object.keys(body).length !== 1 || typeof body.id !== 'string') throw new ReportError('任务编号无效');
            if (pathname === rankings + '/stop') return send(200, industry.stop(body.id));
            return send(200, pathname.endsWith('/stop') ? tasks.stop(body.id) : tasks.resume(body.id));
        }
        return send(404, { error: '操作不存在' });
    } catch (error) {
        if (error instanceof ReportError) return send(error instanceof Busy ? 409 : 400, { error: error.message });
        return send(500, { error: '本机操作失败，请检查设置和数据目录' });
    }
}

module.exports = { handleBrowserRequest, setupPath };
