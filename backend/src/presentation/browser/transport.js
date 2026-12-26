const { accepts } = require('./navigation');
const { attachTaskPointer } = require('./task-pointer');

// 沿用 PushCenter 的进程内 CDP 传输，只向 Playwright 暴露本任务的页面和弹窗。
class PageTransport {
    constructor(root, createPage) {
        this.root = root;
        this.createPage = createPage;
        this.targets = new Map();
        this.sessions = new Map();
        root.debugger.attach('1.3');
    }

    async attach(contents, opener) {
        const remote = contents.debugger;
        if (contents !== this.root) remote.attach('1.3');
        const { targetInfo } = await remote.sendCommand('Target.getTargetInfo');
        if (this.closed || contents.isDestroyed()) throw new Error('采集页面已关闭。');
        const targetId = targetInfo.targetId;
        const sessionId = 'view-' + contents.id;
        const openerId = opener && this.sessions.get('view-' + opener.id)?.targetId;
        const target = { contents, targetId, sessionId, pointer: attachTaskPointer(contents) };
        this.targets.set(targetId, target);
        this.sessions.set(sessionId, target);
        const forward = (_event, method, params, child) => {
            if (!child && !this.closed) this.onmessage?.({ method, params, sessionId });
        };
        remote.on('message', forward);
        remote.once('detach', () => {
            target.pointer.close();
            remote.off('message', forward);
            this.targets.delete(targetId);
            this.sessions.delete(sessionId);
            if (!this.closed) this.onmessage?.({ method: 'Target.detachedFromTarget', params: { sessionId, targetId } });
        });
        this.onmessage?.({ method: 'Target.attachedToTarget', params: {
            sessionId, waitingForDebugger: false,
            targetInfo: { ...targetInfo, type: 'page', browserContextId: targetInfo.browserContextId || 'shop', openerId }
        } });
        return targetId;
    }

    pausePointer(contents, paused) {
        this.sessions.get('view-' + contents.id)?.pointer.pause(paused);
    }

    async dispatch({ method, params, sessionId }) {
        if (this.closed) throw new Error('采集页面已关闭。');
        if (sessionId) {
            const target = this.sessions.get(sessionId);
            if (!target) throw new Error('找不到采集页面。');
            if (method === 'Page.navigate' && !accepts(params?.url)) throw new Error('采集页面地址无效。');
            // 子目标由 Electron 管理，后台采集不抢占用户正在查看的标签。
            if (method === 'Target.setAutoAttach' || method === 'Page.bringToFront') return {};
            const result = await target.contents.debugger.sendCommand(method, params);
            if (method === 'Input.dispatchMouseEvent' && params && !this.closed) target.pointer.show(params);
            return result;
        }
        if (method === 'Browser.getVersion' || method === 'Target.getTargetInfo') {
            return this.root.debugger.sendCommand(method);
        }
        if (method === 'Target.setAutoAttach') {
            await this.attach(this.root);
            return {};
        }
        if (method === 'Target.createTarget' && params?.url === 'about:blank') {
            const contents = await this.createPage();
            try {
                return { targetId: await this.attach(contents) };
            } catch (error) {
                if (!contents.isDestroyed()) contents.close();
                throw error;
            }
        }
        if (method === 'Target.closeTarget') {
            const target = this.targets.get(params?.targetId);
            target?.contents.close();
            return { success: !!target };
        }
        throw new Error('不支持此浏览器操作。');
    }

    send(command) {
        const { id, sessionId } = command;
        void this.dispatch(command).then(
            result => this.onmessage?.({ id, sessionId, result }),
            error => this.onmessage?.({ id, sessionId, error: { code: -32000, message: String(error.message) } })
        );
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        const contents = new Set([this.root, ...Array.from(this.targets.values(), target => target.contents)]);
        for (const page of contents) {
            if (!page.isDestroyed() && page.debugger.isAttached()) page.debugger.detach();
        }
        this.onclose?.();
    }
}

module.exports = { PageTransport };
