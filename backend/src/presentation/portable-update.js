const fs = require('node:fs/promises');
const path = require('node:path');
const { ReleaseError, checkRelease, downloadAsset, releasesPageUrl } = require('./github-release');

async function discard(folder) {
    if (folder) await fs.rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}

class UpdateManager {
    #config;
    #asset;
    #file;
    #controller = new AbortController();

    constructor(config) {
        this.#config = config;
        this.state = { current: config.current, mode: config.mode, phase: 'idle' };
    }

    #set(patch) {
        if (this.#controller.signal.aborted) return this.state;
        this.state = { ...this.state, message: undefined, ...patch };
        this.#config.notify?.(this.state);
        return this.state;
    }

    async #discardFile() {
        if (!this.#file) return;
        const folder = path.dirname(this.#file);
        this.#file = undefined;
        await discard(folder);
    }

    async check() {
        const { current, mode, fetch } = this.#config;
        const { signal } = this.#controller;
        const previous = this.state.phase;
        if (signal.aborted || !['installer', 'portable'].includes(mode) ||
            !['idle', 'latest', 'available', 'error', 'ready'].includes(previous)) return this.state;
        this.#set({ phase: 'checking' });
        try {
            const next = await checkRelease(mode, current, fetch, signal);
            if (signal.aborted) return this.state;
            if (this.#file && next && next.version === this.#asset.version && next.sha256 === this.#asset.sha256 &&
                (next.size === undefined || next.size === this.state.received)) {
                return this.#set({ phase: 'ready' });
            }
            await this.#discardFile();
            this.#asset = next;
            return this.#set({ phase: next ? 'available' : 'latest', version: next?.version, size: next?.size, received: undefined });
        } catch (error) {
            if (signal.aborted) return this.state;
            const message = error instanceof ReleaseError ? error.message : '无法检查更新，请检查网络后重试。';
            return this.#set({ phase: this.#asset ? previous : 'error', message });
        }
    }

    async download() {
        const item = this.#asset;
        const { signal } = this.#controller;
        if (signal.aborted || !item || !['available', 'ready'].includes(this.state.phase)) return this.state;
        this.#set({ phase: 'downloading', received: 0, size: item.size });
        const { root, fetch } = this.#config;
        let folder;
        try {
            await this.#discardFile();
            await fs.mkdir(root, { recursive: true });
            folder = await fs.mkdtemp(path.join(root, 'package-'));
            const file = path.join(folder, item.name);
            const received = await downloadAsset(item, file, fetch,
                (received, size) => this.#set({ received, size }), signal);
            signal.throwIfAborted();
            this.#file = file;
            return this.#set({ phase: 'ready', received, size: received });
        } catch (error) {
            await discard(folder);
            const message = error instanceof ReleaseError ? error.message : '下载未完成，请检查网络和磁盘空间后重试。';
            return this.#set({ phase: 'available', received: undefined, size: item.size, message });
        }
    }

    async install(launch) {
        const { mode } = this.#config;
        if (this.#controller.signal.aborted || this.state.phase !== 'ready' || !this.#file) return this.state;
        this.#set({ phase: 'installing' });
        try {
            await launch(mode, this.#file, this.#asset.sha256);
            return this.state;
        } catch (error) {
            if (error?.code === 'UPDATE_INVALID') {
                await this.#discardFile();
                return this.#set({ phase: 'available', received: undefined, message: '更新包校验失败，请重新下载。' });
            }
            let message = '无法启动更新，请稍后再试。';
            if (error?.code === 'UPDATE_BUSY') message = '请先停止监控或转录，等待采集和同步完成后再更新。';
            else if (error?.code === 'UPDATE_HELPER') message = '无法启动更新助手，请检查磁盘空间及程序目录权限。';
            return this.#set({ phase: 'ready', message });
        }
    }

    async prune() {
        const { root } = this.#config;
        const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
        const cutoff = Date.now() - 24 * 60 * 60 * 1000;
        for (const entry of entries) {
            if (!entry.isDirectory() || !/^package-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
            const folder = path.join(root, entry.name);
            if (this.#file && folder === path.dirname(this.#file)) continue;
            const info = await fs.lstat(folder).catch(() => null);
            if (info?.isDirectory() && info.mtimeMs < cutoff) await discard(folder);
        }
    }

    stop() {
        this.#controller.abort();
    }
}

module.exports = { UpdateManager, releasesPageUrl, checkRelease };
