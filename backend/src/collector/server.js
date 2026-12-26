/**
 * 数据采集接收服务 (Collector Server)
 * 职责：
 * 1. 监听本地 127.0.0.1:28888 端口
 * 2. 管理三店直播监控并接收实时数据
 * 3. 驱动计算引擎与本地存储
 * 4. 提供 SSE (Server-Sent Events) 实时推送大屏数据
 * 5. 托管弹性大屏 Web UI 页面
 */

const http = require('http');
const path = require('path');
const fs = require('fs');
const { randomUUID } = require('crypto');
const { version: appVersion } = require('../../package.json');
const { MetricsCalculator } = require('../calculator/engine');
const { LocalStore } = require('../storage/store');
const { FeishuSettings } = require('../storage/settings');
const { handleQianchuanRequest, handleLivePerformanceRequest } = require('./qianchuan');
const { localRequestOrigin, hasDashboardOrigin } = require('./local-request');
const { handleFeishuSettings } = require('./settings');
const { FeishuSync } = require('./feishu-sync');
const { LiveArchive } = require('./live-archive/tasks');
const { controlPath, pollPath, liveControlPath, previewPath, transcriptionPath, discoveryPath,
    ScriptCommands, handleCommandRequest } = require('./commands');
const { TranscriptionSessions } = require('./transcription/sessions');
const { ManagedLive } = require('./managed-live');
const { openInstallPage, userscriptPath } = require('./live-browser');
const { checkPlaywrightExtensions } = require('./playwright-extension');
const { servePerformance } = require('../presentation/performance');
const { BrowserOperations } = require('./browser-operations');
const { IndustryTasks } = require('./industry/tasks');
const { productBoards } = require('./industry/report');
const { IndustryReports } = require('../storage/industry');
const { CollectionTasks } = require('./qianchuan-browser/tasks');
const { handleBrowserRequest, setupPath } = require('./qianchuan-browser/routes');
const dashboardAssetTypes = new Map([
    ['/logo.jpg', 'image/jpeg'],
    ['/software-update.css', 'text/css'],
    ['/software-update.js', 'text/javascript'],
    ['/theme.css', 'text/css'],
    ['/shop-browser.css', 'text/css'],
    ['/shop-browser.js', 'text/javascript'],
    ['/live-monitor.css', 'text/css'],
    ['/live-monitor.js', 'text/javascript'],
    ['/live-preview.css', 'text/css'],
    ['/live-preview.js', 'text/javascript'],
    ['/live-transcription.css', 'text/css'],
    ['/live-transcription.js', 'text/javascript'],
    ['/settings.css', 'text/css'],
    ['/settings.js', 'text/javascript'],
    ['/feishu-connect.css', 'text/css'],
    ['/feishu-connect.js', 'text/javascript'],
    ['/feishu-sync.css', 'text/css'],
    ['/feishu-grid.js', 'text/javascript'],
    ['/feishu-sync.js', 'text/javascript'],
    ['/feishu-live.css', 'text/css'],
    ['/feishu-live.js', 'text/javascript'],
    ['/verification.js', 'text/javascript'],
    ['/collection.js', 'text/javascript'],
    ['/industry.css', 'text/css'],
    ['/industry.js', 'text/javascript'],
    ['/commands.js', 'text/javascript']
]);

function withoutChat(snapshot) {
    return { ...snapshot, rooms: snapshot.rooms.map(room => ({ ...room, recentComments: [] })) };
}

class CollectorServer {
    constructor(options = {}) {
        this.port = options.port ?? 28888;
        this.host = options.host || '127.0.0.1';
        this.calculator = options.calculator || new MetricsCalculator();
        this.store = options.store || new LocalStore(options.dataDir);
        this.settings = new FeishuSettings(options.settingsDir);
        if (options.browserCollection && ['127.0.0.1', 'localhost', '::1'].includes(this.host)) {
            const drivers = options.browserCollection;
            if (!drivers.embedded && drivers.openLiveBrowser) {
                const { LiveMonitor } = require('./live-monitor');
                this.liveMonitor = new LiveMonitor(options.settingsDir, drivers.openLiveBrowser);
                const install = drivers.openInstallPage ?? openInstallPage;
                this.browserSetup = {
                    check: drivers.checkPlaywrightExtensions ?? checkPlaywrightExtensions,
                    open: (browser, kind) => install(browser, kind, this.server.address())
                };
            } else {
                this.liveMonitor = new ManagedLive(options.settingsDir, {
                    embedded: drivers.embedded,
                    drivers: drivers.liveChrome,
                    beforeClose: run => this.transcription.stopRun(run),
                    emit: event => {
                        if (this._applyEvent(event)) this.broadcastSnapshot();
                    },
                    release: roomId => {
                        this.calculator.rooms.delete(roomId);
                        this.sentinelLastSeen.delete(roomId);
                        this.refreshRequest.targetRoomIds.delete(roomId);
                        this.refreshRequest.acknowledgedRoomIds.delete(roomId);
                        this.broadcastSnapshot();
                    }
                });
                this.transcription = new TranscriptionSessions(this.liveMonitor, this.store.dataDir, drivers.transcription,
                    () => this.broadcastTranscription());
            }
            this.browser = new BrowserOperations(options.settingsDir, drivers.connect, drivers.embedded);
            this.liveArchive = new LiveArchive({
                settings: this.settings, browser: this.browser, liveMonitor: this.liveMonitor,
                drivers: drivers.liveArchive, fetchImpl: options.feishuFetch
            });
            const collectors = (drivers === true || drivers.embedded) && process.platform === 'win32'
                ? { downloadRoster: require('./dingtalk-download').downloadRoster, ...drivers } : drivers;
            this.feishuSync = new FeishuSync({
                settings: this.settings, browser: this.browser, dataDir: this.store.dataDir,
                download: collectors.downloadRoster, fetchImpl: options.feishuFetch, registerFeishuApp: options.registerFeishuApp
            });
            this.collection = new CollectionTasks(this.store, this.browser, {
                ...collectors, onRoster: roster => this.feishuSync.fromPerformance(roster)
            });
            this.industry = new IndustryTasks(new IndustryReports(this.store.dataDir), this.browser, drivers.collectRanking);
        }
        this.feishuFetch = options.feishuFetch;
        this.scriptCommands = new ScriptCommands(Date.now, this.liveMonitor);
        this.pendingChanges = 0;
        this.serverInstanceId = options.serverInstanceId || randomUUID();
        this.server = null;
        this.sseClients = new Map();
        this.lastLiveStatus = '';
        this.pendingArchives = new Map();
        this.broadcastInterval = null;
        this.refreshRequest = {
            id: '',
            requestedAtIso: '',
            targetRoomIds: new Set(),
            acknowledgedRoomIds: new Set()
        };
        this.liveDataSince = Date.now();
        this.sentinelLastSeen = new Map();
    }

    _getRefreshRequestStatus() {
        const request = this.refreshRequest;
        const requestedRoomCount = request.targetRoomIds.size;
        const acknowledgedRoomCount = request.acknowledgedRoomIds.size;
        return {
            status: !request.id ? 'idle' :
                (acknowledgedRoomCount >= requestedRoomCount ? 'complete' : 'pending'),
            refreshRequestId: request.id,
            requestedAtIso: request.requestedAtIso,
            requestedRoomCount,
            acknowledgedRoomCount,
            pendingRoomCount: Math.max(0, requestedRoomCount - acknowledgedRoomCount)
        };
    }

    start(callback) {
        this.server = http.createServer((req, res) => {
            this._handleRequest(req, res);
        });

        // 定时向所有 SSE 客户端广播最新快照
        this.broadcastInterval = setInterval(() => {
            this.broadcastSnapshot();
        }, 1000);

        this.server.listen(this.port, this.host, () => {
            const address = this.server.address();
            const actualPort = address?.port ?? this.port;
            void this.liveMonitor?.restore();
            console.log(`[CollectorServer] 本地总控服务已启动: http://${this.host}:${actualPort}`);
            if (callback) callback(null, { host: this.host, port: actualPort });
        });

        this.server.on('error', (err) => {
            console.error('[CollectorServer] 启动失败:', err);
            if (callback) callback(err);
        });
    }

    stop(callback) {
        if (this.broadcastInterval) {
            clearInterval(this.broadcastInterval);
            this.broadcastInterval = null;
        }
        for (const client of this.sseClients.keys()) {
            try { client.end(); } catch {}
        }
        this.sseClients.clear();
        this.pendingArchives.clear();

        const shutdown = Promise.allSettled([
            this.browser?.shutdown(), this.feishuSync?.shutdown(), this.transcription?.shutdown(), this.liveMonitor?.stop?.()
        ]);
        const finalize = async () => {
            if ((await shutdown).some(item => item.status === 'rejected')) console.warn('部分采集窗口未能正常关闭');
            this.store?.qianchuan?.close?.();
            this.store?.livePerformance?.close?.();
            this.industry?.reports.close();
            if (callback) callback();
        };

        if (this.server) {
            this.server.close(finalize);
        } else {
            finalize();
        }
    }

    broadcastTranscription() {
        if (!this.transcription || !this.sseClients.size) return;
        const status = JSON.stringify(this.transcription.view());
        if (status === this.lastTranscription) return;
        this.lastTranscription = status;
        for (const [client, dashboard] of this.sseClients) {
            if (!dashboard) continue;
            try { client.write('event: live:transcription\ndata: ' + status + '\n\n'); }
            catch { this.sseClients.delete(client); }
        }
    }

    broadcastSnapshot() {
        if (this.sseClients.size === 0) {
            this.pendingArchives.clear();
            return;
        }
        const snapshot = this.calculator.getDashboardSnapshot();
        const data = `data: ${JSON.stringify(snapshot)}\n\n`;
        let publicData;
        let changes = '';
        if (this.liveMonitor) {
            const status = JSON.stringify(this.liveMonitor.view());
            if (status !== this.lastLiveStatus) {
                this.lastLiveStatus = status;
                changes += 'event: live:monitor\ndata: ' + status + '\n\n';
            }
        }
        this.broadcastTranscription();
        for (const [type, date] of this.pendingArchives) {
            changes += `event: qianchuan:archive\ndata: ${JSON.stringify({ type, date })}\n\n`;
        }
        this.pendingArchives.clear();
        for (const [client, isDashboard] of this.sseClients) {
            try {
                if (!isDashboard) publicData ??= 'data: ' + JSON.stringify(withoutChat(snapshot)) + '\n\n';
                client.write(isDashboard ? data + changes : publicData);
            } catch {
                this.sseClients.delete(client);
            }
        }
    }

    reserveUpdate() {
        const monitoring = Array.from(this.liveMonitor?.runs.values() || []).some(run => run.state !== 'error');
        const transcribing = Array.from(this.transcription?.entries.values() || []).some(entry => entry.task);
        if (this.releaseUpdate || this.pendingChanges || this.browser?.operation || this.feishuSync?.operation || this.feishuSync?.connect.busy ||
            this.liveArchive?.operation || this.transcription?.model.pending || monitoring || transcribing ||
            this.scriptCommands.hasActiveWork()) {
            throw Object.assign(new Error('任务正在运行，请稍后更新'), { code: 'UPDATE_BUSY' });
        }
        const release = () => {
            if (this.releaseUpdate === release) this.releaseUpdate = null;
        };
        this.releaseUpdate = release;
        return release;
    }

    async _handleRequest(req, res) {
        if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) return this._routeRequest(req, res);
        if (this.releaseUpdate) {
            req.resume();
            return res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' })
                .end(JSON.stringify({ error: '正在准备更新，请稍后再试' }));
        }
        // 读入请求体和检查店铺绑定期间，任务还没有登记到采集器。
        this.pendingChanges++;
        try {
            await this._routeRequest(req, res);
            // 回调式接口会在请求体读完前返回，异步接口则可能在客户端断开后继续执行。
            if (!res.writableFinished && !res.destroyed) {
                await new Promise(resolve => {
                    res.once('finish', resolve);
                    res.once('close', resolve);
                });
            }
        } finally {
            this.pendingChanges--;
        }
    }

    _routeRequest(req, res) {
        const url = new URL(req.url, 'http://127.0.0.1');
        const pathname = url.pathname;
        if (pathname === userscriptPath) return this._serveUserscript(req, res);
        if (pathname === setupPath && !this.browserSetup) return res.writeHead(404).end();
        if (pathname === setupPath || pathname.startsWith('/api/settings/playwright') || pathname.startsWith('/api/qianchuan/collection') ||
            pathname.startsWith('/api/industry/') || pathname.startsWith('/api/feishu/sync') || pathname.startsWith('/api/feishu/live')) {
            return handleBrowserRequest(req, res, pathname, this);
        }
        if ([controlPath, pollPath, liveControlPath, previewPath, transcriptionPath, discoveryPath].includes(pathname)) {
            return handleCommandRequest(req, res, pathname, this.scriptCommands, this.transcription);
        }
        if (pathname === '/api/settings/feishu' || pathname === '/api/settings/feishu/test') {
            return handleFeishuSettings(req, res, this.settings, pathname, this.feishuFetch, this.feishuSync);
        }
        if (pathname === '/api/qianchuan/snapshots') {
            return handleQianchuanRequest(req, res, url, this.store.qianchuan,
                () => this.collection?.clearProducts(), date => this.pendingArchives.set('products', date));
        }
        if (pathname === '/api/qianchuan/live-performance') {
            return handleLivePerformanceRequest(req, res, url, this.store.livePerformance,
                () => this.pendingArchives.set('performance', undefined));
        }
        if (pathname === '/performance' || pathname.startsWith('/performance/')) {
            void servePerformance(req, res, pathname);
            return;
        }

        // 设置跨域头 (允许油猴脚本和本地前端任意访问)
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

        if (req.method === 'OPTIONS') {
            res.writeHead(204);
            res.end();
            return;
        }

        // 路由分发
        if (req.method === 'POST' && pathname === '/api/stream/events') {
            this._handleEvents(req, res);
        } else if (req.method === 'POST' && pathname === '/api/sentinel/heartbeat') {
            this._handleHeartbeat(req, res);
        } else if (req.method === 'POST' && pathname === '/api/control/refresh') {
            this._handleRefreshRequest(req, res);
        } else if (req.method === 'GET' && pathname === '/api/control/refresh') {
            this._handleGetRefreshRequest(req, res);
        } else if (req.method === 'GET' && pathname === '/api/rooms') {
            this._handleGetRooms(req, res);
        } else if (req.method === 'GET' && pathname === '/api/stream/subscribe') {
            this._handleSseSubscribe(req, res);
        } else if (req.method === 'GET' && pathname === '/api/export/csv') {
            this._handleExportCsv(req, res);
        } else if (req.method === 'GET' && dashboardAssetTypes.has(pathname)) {
            fs.readFile(path.join(__dirname, '../presentation/renderer', pathname.slice(1)), (err, source) => {
                if (err) return res.writeHead(404).end();
                const type = dashboardAssetTypes.get(pathname);
                res.writeHead(200, {
                    'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type,
                    'X-Content-Type-Options': 'nosniff',
                    'Cache-Control': 'no-cache'
                }).end(source);
            });
        } else if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
            this._serveDashboardHtml(req, res);
        } else {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Endpoint not found' }));
        }
    }

    _serveUserscript(req, res) {
        if (!this.browserSetup) return res.writeHead(404).end();
        const origin = localRequestOrigin(req, userscriptPath);
        const extension = /^(?:chrome|moz)-extension:\/\/[a-z0-9-]+$/i.test(req.headers.origin || '');
        if (!origin || (!extension && !hasDashboardOrigin(req, origin))) return res.writeHead(403).end();
        if (req.url !== userscriptPath) return res.writeHead(400).end();
        if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end();
        // 便携版在 resources 下保留与源码目录相同的 frontend/src 相对路径。
        fs.readFile(path.join(__dirname, '../../../frontend/src', userscriptPath), (err, source) => {
            if (err) return res.writeHead(404).end();
            res.writeHead(200, {
                'Content-Type': 'text/javascript; charset=utf-8',
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
                'Cross-Origin-Resource-Policy': 'same-origin'
            }).end(source);
        });
    }

    _readJsonBody(req, callback) {
        let body = '';
        req.on('data', chunk => {
            body += chunk;
            if (body.length > 5 * 1024 * 1024) { // 5MB 保护限制
                req.destroy();
            }
        });
        req.on('end', () => {
            try {
                const parsed = JSON.parse(body || '{}');
                callback(null, parsed);
            } catch (err) {
                callback(err);
            }
        });
    }

    _applyEvent(event) {
        if (event?.sourceChannel === 'reconnect' || event?.sourceChannel === 'control_refresh') return false;
        const observedAt = Date.parse((event?.eventType === 'PRODUCT_LIST' && event.productDataObservedAtIso) || event?.timestampIso);
        if (!Number.isFinite(observedAt) || observedAt < this.liveDataSince) return false;
        const result = this.calculator.handleEvent(event);
        if (!result || result.skipped) return false;
        this.sentinelLastSeen.set(result.roomId, result.lastHeartbeatTs);
        if (event.eventType === 'CORE_METRICS' && this.refreshRequest.targetRoomIds.has(result.roomId)) {
            this.refreshRequest.acknowledgedRoomIds.add(result.roomId);
        }
        return true;
    }

    _handleEvents(req, res) {
        this._readJsonBody(req, (err, payload) => {
            if (err) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid JSON payload' }));
                return;
            }

            const { stream, ...body } = payload || {};
            const events = Array.isArray(body.events) ? body.events : (payload ? [body] : []);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            // 旧版本会在 HTTP 失败时无限重试，明确拒收并保持请求成功。
            if (events.some(event => !this.scriptCommands.acceptsStream(stream, event?.roomId, event?.eventType ?? ''))) {
                return res.end(JSON.stringify({ status: 'ok', received: events.length, applied: 0, streamAccepted: false }));
            }
            let appliedCount = 0;
            this.calculator.checkTimeouts();

            for (const event of events) {
                if (this._applyEvent(event)) appliedCount++;
            }

            res.end(JSON.stringify({ status: 'ok', received: events.length, applied: appliedCount, streamAccepted: true }));

            // 立即向大屏推流
            this.broadcastSnapshot();
        });
    }

    _handleHeartbeat(req, res) {
        this._readJsonBody(req, (err, heartbeat) => {
            if (err) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid heartbeat JSON' }));
                return;
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            const roomId = heartbeat?.roomId ? String(heartbeat.roomId) : '';
            if (!this.scriptCommands.acceptsStream(heartbeat?.stream, roomId)) {
                return res.end(JSON.stringify({ status: 'ok', streamAccepted: false }));
            }
            const now = Date.now();
            this.calculator.checkTimeouts(now);
            if (roomId) {
                this.sentinelLastSeen.set(roomId, now);
                this.calculator.handleHeartbeat(heartbeat);
            }
            res.end(JSON.stringify({
                status: 'ok', streamAccepted: true,
                serverInstanceId: this.serverInstanceId,
                refreshRequestId: this.refreshRequest.targetRoomIds.has(roomId) ? this.refreshRequest.id : '',
                liveDataSinceIso: new Date(this.liveDataSince).toISOString(),
                serverTimeIso: new Date(now).toISOString(),
                activeRoomsCount: this._onlineSentinels(now).size
            }));

            this.broadcastSnapshot();
        });
    }

    _onlineSentinels(now) {
        for (const [roomId, lastSeen] of this.sentinelLastSeen) {
            if (now - lastSeen > this.calculator.heartbeatTimeoutMs) {
                this.sentinelLastSeen.delete(roomId);
            }
        }
        return new Set(this.sentinelLastSeen.keys());
    }

    _handleRefreshRequest(req, res) {
        this._readJsonBody(req, (err) => {
            if (err) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid refresh JSON' }));
                return;
            }

            try {
                this.store.clearLiveCache();
            } catch (error) {
                console.error('[CollectorServer] 清除直播缓存失败:', error);
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Could not clear the live monitoring cache' }));
                return;
            }

            const now = Date.now();
            this.liveDataSince = now + 1;
            this.calculator.rooms.clear();
            this.calculator.processedEventIds.clear();
            this.refreshRequest = {
                id: randomUUID(),
                requestedAtIso: new Date(this.liveDataSince).toISOString(),
                targetRoomIds: this._onlineSentinels(now),
                acknowledgedRoomIds: new Set()
            };
            this.broadcastSnapshot();

            res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(this._getRefreshRequestStatus()));
        });
    }

    _handleGetRefreshRequest(req, res) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(this._getRefreshRequestStatus()));
    }

    _handleGetRooms(req, res) {
        const snapshot = this.calculator.getDashboardSnapshot();
        const isDashboard = hasDashboardOrigin(req, localRequestOrigin(req, '/api/rooms'));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(isDashboard ? snapshot : withoutChat(snapshot)));
    }

    _handleSseSubscribe(req, res) {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'Access-Control-Allow-Origin': '*'
        });

        // 首次连接推送当前快照
        const snapshot = this.calculator.getDashboardSnapshot();
        const origin = localRequestOrigin(req, '/api/stream/subscribe');
        const isDashboard = hasDashboardOrigin(req, origin);
        res.write('data: ' + JSON.stringify(isDashboard ? snapshot : withoutChat(snapshot)) + '\n\n');
        this.sseClients.set(res, isDashboard);
        if (isDashboard && this.liveMonitor) {
            res.write('event: live:monitor\ndata: ' + JSON.stringify(this.liveMonitor.view()) + '\n\n');
        }
        if (isDashboard && this.transcription) {
            res.write('event: live:transcription\ndata: ' + JSON.stringify(this.transcription.view()) + '\n\n');
        }

        req.on('close', () => {
            this.sseClients.delete(res);
        });
    }

    _handleExportCsv(req, res) {
        const snapshot = this.calculator.getDashboardSnapshot();
        const csvContent = this.store.exportRoomsToCsv(snapshot.rooms);
        const fileName = `douyin_live_monitoring_${Date.now()}.csv`;

        res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${fileName}"`
        });
        res.end(csvContent);
    }

    _serveDashboardHtml(req, res) {
        const htmlPath = path.resolve(__dirname, '../presentation/renderer/index.html');
        try {
            const workspace = fs.readFileSync(path.join(path.dirname(htmlPath), 'performance', 'view.html'), 'utf8');
            const html = fs.readFileSync(htmlPath, 'utf8').replace('<!--APP_VERSION-->', `v${appVersion}`)
                .replace('<!--INDUSTRY_ENABLED-->', String(Boolean(this.industry)))
                .replace('<!--FEISHU_SYNC_ENABLED-->', String(Boolean(this.feishuSync)))
                .replace('<!--INDUSTRY_BOARDS-->', productBoards.join(','))
                .replace('<!--PERFORMANCE_WORKSPACE-->', () => workspace);
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY' });
            res.end(html);
        } catch (error) {
            console.error('[CollectorServer] 读取总控页面失败', error);
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('总控页面加载失败');
        }
    }
}

module.exports = {
    CollectorServer
};
