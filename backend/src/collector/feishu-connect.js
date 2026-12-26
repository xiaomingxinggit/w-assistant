const { randomUUID } = require('node:crypto');
const { FeishuResourcesConflict } = require('../storage/settings');
const { Busy } = require('./browser-operations');
const { ReportError } = require('./qianchuan-browser/network');
const { identify, readState, checkScopes } = require('./feishu-setup');
const { clear } = require('./feishu-binding');
const { registerFeishuApp, authorizeDrive } = require('./feishu-registration');
const { needsPersonalDrive } = require('./feishu-workspace');

const invalid = '连接状态已变化，请重新打开飞书设置。';
const active = new Set(['waiting', 'checking', 'approval', 'confirm']);
const errors = {
    access_denied: '已取消飞书授权。',
    unsupported_domain: '请使用中国大陆版飞书扫码。',
    expired_token: '二维码已失效，请重新扫码。'
};

class FeishuConnect {
    constructor(sync, register = registerFeishuApp) {
        this.sync = sync;
        this.register = register;
    }

    get busy() {
        return active.has(this.current?.view.phase) || Boolean(this.current?.work);
    }

    set(session, phase, fields = {}) {
        clearTimeout(session.timer);
        session.view = { sessionId: session.id, phase, ...fields };
        if (active.has(phase) && fields.expiresAt) {
            session.timer = setTimeout(() => this.close(session, 'expired'), Math.max(0, fields.expiresAt - Date.now()));
            session.timer.unref();
        }
        return session.view;
    }

    close(session, phase) {
        session.controller.abort();
        session.offer = null;
        return this.set(session, phase);
    }

    failure(session, error) {
        session.offer = null;
        if (session.controller.signal.aborted) return session.view;
        if (error.permissionDenied && session.appId) {
            return this.set(session, 'approval', {
                expiresAt: Date.now() + 15 * 60000,
                message: error.message,
                permissionUrl: 'https://open.feishu.cn/app/' + session.appId + '/auth'
            });
        }
        const message = error instanceof ReportError || error instanceof FeishuResourcesConflict
            ? error.message : errors[error.code] || '无法完成飞书连接，请重试。';
        return this.set(session, error.code === 'expired_token' ? 'expired' : 'error', {
            message, pendingConnection: Boolean(session.appId)
        });
    }

    async check(session) {
        const { signal } = session.controller;
        const { sync } = this;
        const { revision, pending } = await sync.settings.registration(signal);
        signal.throwIfAborted();
        if (session.revision !== undefined && revision !== session.revision) throw new ReportError(invalid);
        const credentials = pending || await this.register({
            fetchImpl: sync.fetchImpl, signal, appId: session.previousApp,
            onQRCodeReady: info => {
                signal.throwIfAborted();
                this.set(session, 'waiting', { qrCode: info.qrCode, expiresAt: info.expiresAt });
            }
        });
        signal.throwIfAborted();
        this.set(session, 'checking', { expiresAt: Date.now() + 3 * 60000 });
        const { appId, openId } = credentials;
        if (session.previousApp && session.previousApp !== appId) throw new ReportError('请使用原应用恢复飞书同步。');
        // 手机确认后先保存加密凭证，关闭窗口或断网后仍可继续核对。
        session.revision = pending ? revision : await sync.settings.stageRegistration(credentials, revision);
        session.appId = appId;
        signal.throwIfAborted();
        const info = await identify(sync, appId, signal, credentials);
        signal.throwIfAborted();
        if (openId && openId !== info.ownerId) {
            await sync.settings.patch({}, { revision: session.revision, connection: 'discard' });
            session.appId = null;
            throw new ReportError('扫码人与应用所有者不一致，请使用本人的飞书账号。');
        }
        const { appName, ownerId, ownerName } = info;
        const local = await sync.setup.state({ appId, hasAppSecret: true });
        checkScopes(info.scopes);
        const personalDrive = await needsPersonalDrive(info.api, { appId, ownerId }, local.pending);
        let drive;
        if (personalDrive) {
            checkScopes(info.scopes, true);
            const grant = await authorizeDrive({
                ...credentials, fetchImpl: sync.fetchImpl, signal,
                onQRCodeReady: ({ qrCode, expiresAt }) => {
                    signal.throwIfAborted();
                    this.set(session, 'waiting', { qrCode, expiresAt, personalDrive, pendingConnection: true });
                }
            });
            signal.throwIfAborted();
            this.set(session, 'checking', { expiresAt: Date.now() + 3 * 60000 });
            info.api = await info.api.personalDrive(grant.accessToken, ownerId);
            drive = { ...grant, ownerId };
        }
        const { selection, resume, restore, space, roster } = await sync.setup.inspect(appId, info, local);
        signal.throwIfAborted();
        session.offer = { appId, ownerId, selection, revision: session.revision, drive };
        this.set(session, 'confirm', { appName, ownerName, ownerId, resume, restore, personalDrive,
            existingFolder: Boolean(space), existingBase: Boolean(roster), expiresAt: Date.now() + 5 * 60000 });
    }

    checkInBackground(session) {
        this.set(session, 'checking', { expiresAt: Date.now() + 3 * 60000 });
        session.work = this.check(session).catch(error => this.failure(session, error)).finally(() => {
            session.work = null;
        });
        return session.view;
    }

    async start() {
        if (this.busy) throw new Busy('已有飞书连接正在进行，请先取消。');
        if (await this.sync.destination()) throw new Busy('请先解除现有飞书绑定。');
        const previousApp = await this.sync.restoreApp();
        if (!previousApp && (await readState(this.sync.binding) || await readState(this.sync.setup.file)) &&
            !(await this.sync.settings.registration()).pending) {
            throw new Busy('请先继续手动配置或解除现有绑定。');
        }
        if (this.busy || this.sync.closed) throw new Busy(invalid);
        this.current = { id: randomUUID(), controller: new AbortController(), previousApp };
        return this.checkInBackground(this.current);
    }

    async confirm(session) {
        const { sync } = this;
        if (sync.operation || session.work) throw new Busy('请等待当前操作完成。');
        const offer = session.offer;
        sync.browser.assertFree();
        this.set(session, 'checking');
        session.work = sync.browser.run(session.controller, async signal => {
            const { pending, revision } = await sync.settings.registration(signal);
            if (!pending || revision !== offer.revision || pending.appId !== offer.appId) throw new ReportError(invalid);
            await sync.setup.create(offer, signal, pending);
            session.offer = null;
            return this.set(session, 'connected');
        }).catch(error => this.failure(session, error)).finally(() => {
            session.work = null;
            session.committing = false;
        });
        session.committing = true;
        return session.work;
    }

    async run(body) {
        const { action, sessionId, url, bindingRevision } = body;
        const count = Object.keys(body).length;
        const { sync } = this;
        if (sync.closed) throw new Busy(invalid);
        if (count === 1 && action === 'start') return this.start();
        if (count === 3 && action === 'disconnect' && typeof url === 'string' && typeof bindingRevision === 'string') {
            if (this.busy || sync.operation) throw new Busy('请等待当前操作结束。');
            await sync.browser.run(new AbortController(), () => clear(sync, url, bindingRevision));
            return { phase: 'disconnected' };
        }
        const session = this.current;
        if (count !== 2 || !session || session.id !== sessionId) throw new ReportError(invalid);
        const { phase, expiresAt } = session.view;
        if (expiresAt && Date.now() >= expiresAt) return this.close(session, 'expired');
        if (action === 'status') return session.view;
        if (action === 'cancel' && !session.committing) {
            this.close(session, 'cancelled');
            await session.work;
            return session.view;
        }
        if (action === 'retry' && phase === 'approval' && !session.work) return this.checkInBackground(session);
        if (action === 'confirm' && phase === 'confirm') return this.confirm(session);
        throw new ReportError(invalid);
    }

    async shutdown() {
        const session = this.current;
        if (!session) return;
        this.close(session, 'cancelled');
        await session.work;
    }
}

module.exports = { FeishuConnect };
