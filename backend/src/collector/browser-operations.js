const { BrowserSettings, connect } = require('./qianchuan-browser/connection');
const { ReportError } = require('./qianchuan-browser/network');

class Busy extends ReportError {}

class BrowserOperations {
    constructor(settingsDir, connectBrowser = connect, embedded) {
        this.embedded = embedded;
        this.settings = embedded ? { view: async () => ({ embedded: true }) } : new BrowserSettings(settingsDir);
        this.connect = connectBrowser;
    }

    assertFree() {
        if (this.operation || this.closed) throw new Busy('正在连接或采集，请稍后再试');
    }

    run(controller, action) {
        this.assertFree();
        this.controller = controller;
        this.operation = Promise.resolve().then(() => action(controller.signal)).finally(() => {
            this.operation = null;
            this.controller = null;
        });
        return this.operation;
    }

    async open(signal, progress, profile = 'shared') {
        if (this.embedded) {
            signal.throwIfAborted();
            progress?.('正在打开内置浏览器');
            return this.embedded.open(profile, signal, { collection: true });
        }
        const settings = await this.settings.read(signal);
        signal.throwIfAborted();
        progress?.(settings.token ? '正在连接 Chrome 扩展' : '请在 Chrome 扩展页确认连接');
        return this.connect(settings, signal);
    }

    configure(body, test) {
        return this.run(new AbortController(), async signal => {
            if (this.embedded) return test ? { ok: true, embedded: true } : this.settings.view();
            if (!test) return this.settings.patch(body);
            const session = await this.open(signal);
            await session.close();
            return { ok: true };
        });
    }

    async shutdown() {
        this.closed = true;
        this.controller?.abort();
        await this.operation?.catch(() => {});
    }
}

module.exports = { BrowserOperations, Busy };
