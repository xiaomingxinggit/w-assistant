const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { acquireLock } = require('../storage/settings');
const { Busy } = require('./browser-operations');
const { ReportError } = require('./qianchuan-browser/network');
const { filename, readSavedRoster, syncRoster } = require('./dingtalk-roster');
const { syncFeishuRoster } = require('./feishu-base');
const { validSheetUrl } = require('./feishu-sheet');
const { FeishuSetup, target, readState } = require('./feishu-setup');
const { removeLegacy } = require('./feishu-binding');
const { FeishuConnect } = require('./feishu-connect');
const { validWorkspace } = require('./feishu-workspace');

class FeishuSync {
    constructor({ settings, browser, dataDir, download, fetchImpl, registerFeishuApp }) {
        this.settings = settings;
        this.browser = browser;
        this.dataDir = dataDir;
        this.download = download;
        this.fetchImpl = fetchImpl;
        this.file = path.join(settings.directory, 'feishu-roster.json');
        this.binding = path.join(settings.directory, 'feishu-roster-sheet.json');
        this.cache = path.join(settings.directory, 'feishu-roster');
        this.setup = new FeishuSetup(this);
        this.connect = new FeishuConnect(this, registerFeishuApp);
        this.job = { state: 'idle', message: '' };
    }

    prepare() {
        return this.ready ??= removeLegacy(this).catch(error => {
            this.ready = null;
            throw error;
        });
    }

    async destination() {
        await this.prepare();
        const settings = await this.settings.read();
        if (!settings.resources.length) return null;
        const binding = await readState(this.binding);
        if (binding?.version !== 2 || binding.appId !== settings.appId || !validWorkspace(binding.workspace)) return null;
        // 删除后重新粘贴的链接会得到新 ID，只允许恢复同一应用和子表。
        for (const resource of settings.resources) {
            const dest = target(settings, resource);
            if (dest && dest.key === binding.key) return { ...dest, folderUrl: binding.workspace.folderUrl };
        }
        return null;
    }

    async previous(key) {
        let last;
        try { last = JSON.parse(await fs.readFile(this.file, 'utf8')); }
        catch (error) {
            if (error.code === 'ENOENT') return null;
            throw new ReportError('无法读取飞书同步记录，请检查设置目录。');
        }
        if (last?.key !== key) return null;
        if (last.sheetUrl && !validSheetUrl(last.sheetUrl, last.sheetUrl.split('/').at(-1))) {
            throw new ReportError('飞书电子表格链接无效，请检查绑定。');
        }
        return last;
    }

    async sheetBinding(key) {
        let sheet;
        try { sheet = JSON.parse(await fs.readFile(this.binding, 'utf8')); }
        catch (error) {
            if (error.code !== 'ENOENT') throw new ReportError('无法读取电子表格绑定。');
        }
        if (sheet?.version !== 2 || sheet.key !== key) throw new ReportError('请检查飞书电子表格与排班多维表格的绑定。');
        return sheet;
    }

    async restoreApp() {
        const retained = await readState(this.binding);
        if (retained?.version !== 2 || !validWorkspace(retained.workspace) || !/^cli_[\w-]{1,252}$/.test(retained.appId)) return '';
        const { appId, hasAppSecret } = await this.settings.read();
        return !hasAppSecret && (!appId || appId === retained.appId) ? retained.appId : '';
    }

    async view() {
        const dest = await this.destination();
        const last = dest && await this.previous(dest.key);
        const { revision = '', pending } = await this.settings.registration?.() ?? {};
        const canDisconnect = Boolean(dest || pending || await readState(this.binding) || await readState(this.setup.file));
        const interrupted = dest && this.job.state === 'idle' &&
            await fs.stat(path.join(this.cache, dest.key, filename)).then(info => info.isFile(), () => false) &&
            !await fs.stat(this.file + '.lock').then(() => true, () => false);
        const job = interrupted ? { state: 'failed', canRetry: true, message: '上次同步未完成，可重试上传。' } : this.job;
        return {
            ...job, url: dest?.url || '', folderUrl: dest?.folderUrl || '', canDownload: Boolean(this.download),
            bindingRevision: revision, canDisconnect, pendingConnection: !dest && Boolean(pending),
            canRestore: !dest && !pending && canDisconnect && Boolean(await this.restoreApp()),
            last: last && { syncedAt: last.syncedAt, shifts: last.shifts, sheets: last.sheets,
                sheetUrl: last.sheetUrl, sheetIds: last.sheetIds }
        };
    }

    async preview() {
        const dest = await this.destination();
        const last = dest && await this.previous(dest.key);
        if (!last) return null;
        const cached = await readSavedRoster(this.cache);
        if (cached?.hash !== last.hash) throw new ReportError('排班原件已变化，请重新同步。');
        return cached.bytes;
    }

    async start(retry = false) {
        const dest = await this.destination();
        if (!dest) throw new ReportError('请在飞书设置中绑定排班多维表格。');
        if (this.operation || this.closed) throw new Busy('正在同步飞书，请稍后再试。');
        if (!retry) {
            if (!this.download) throw new ReportError('请在 Windows 本机总控下载钉钉排班表。');
            this.browser.assertFree();
        }
        this.run(dest, retry ? 'retry' : 'independent');
        return this.view();
    }

    fromPerformance(roster) {
        if (this.closed) return;
        if (this.operation) {
            this.pending = roster;
            return;
        }
        this.run(null, 'performance', roster);
    }

    run(dest, source, roster) {
        const controller = this.controller = new AbortController();
        const job = { id: randomUUID(), state: 'running', source, message: '正在准备同步' };
        if (dest) this.job = job;
        this.operation = this.execute(dest, job, controller, roster).catch(error => {
            this.job = job;
            job.state = controller.signal.aborted ? 'stopped' : 'failed';
            job.message = controller.signal.aborted ? '已停止同步' :
                error instanceof ReportError ? error.message.replaceAll('\u00b7', ' ') : '飞书同步失败，请检查设置和网络。';
        }).finally(() => {
            this.controller = null;
            this.operation = null;
            const next = this.pending;
            this.pending = null;
            if (next && !controller.signal.aborted) this.fromPerformance(next);
        });
    }

    async execute(dest, job, controller, roster) {
        const { signal } = controller;
        const progress = message => {
            if (!signal.aborted) job.message = message.replaceAll('\u00b7', ' ');
        };
        if (!dest) {
            dest = await this.destination();
            if (!dest) return;
            this.job = job;
        }
        signal.throwIfAborted();
        if (job.source === 'independent') {
            progress('正在打开钉钉');
            const saved = await this.browser.run(controller, () => syncRoster({
                dataDir: this.dataDir, download: this.download, signal, progress
            }));
            roster = saved.roster;
        } else if (job.source === 'retry') {
            roster = await readSavedRoster(this.dataDir) || await readSavedRoster(path.join(this.cache, dest.key));
            if (!roster) throw new ReportError('没有已保存的排班表，请先从钉钉下载。');
        }
        signal.throwIfAborted();
        job.canRetry = true;
        const lock = this.file + '.lock';
        const temporary = this.file + '.' + job.id + '.tmp';
        const bindingFile = this.binding + '.' + job.id + '.tmp';
        const workbook = path.join(this.cache, job.id + '.tmp');
        try { await acquireLock(lock); }
        catch { throw new Busy('其他窗口正在同步飞书，请稍后重试。'); }
        try {
            signal.throwIfAborted();
            const previous = await this.previous(dest.key);
            if (previous && (roster.latest < previous.latest ||
                (roster.latest === previous.latest && roster.modifiedAt < previous.modifiedAt))) {
                throw new ReportError('本地排班早于上次同步的版本，已保留飞书数据。');
            }
            const config = await this.settings.connectionConfig({ appToken: dest.appToken, tableId: dest.tableId }, signal);
            if ((await this.destination())?.key !== dest.key) throw new ReportError('飞书设置已变更，请重新同步。');
            let sheet = await this.sheetBinding(dest.key);
            const saveSheet = async data => {
                await fs.writeFile(bindingFile, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
                await fs.rename(bindingFile, this.binding);
                sheet = data;
            };
            // 电子表格和多维表格无法原子提交。保留正在写入的原件，下一次下载已有改班时先把中断版本补齐。
            const staging = path.join(this.cache, dest.key);
            const stagedFile = path.join(staging, filename);
            let staged = sheet && await readSavedRoster(staging);
            if (staged && (roster.latest < staged.latest || (roster.latest === staged.latest && roster.modifiedAt < staged.modifiedAt))) {
                throw new ReportError('本地排班早于待完成的同步版本，请重新下载。');
            }
            await fs.mkdir(this.cache, { recursive: true, mode: 0o700 });
            const queue = staged && staged.hash !== roster.hash ? [staged, roster] : [roster];
            for (const current of queue) {
                const stageSheet = async () => {
                    if (staged) return;
                    await fs.mkdir(staging, { recursive: true, mode: 0o700 });
                    await fs.writeFile(workbook, current.bytes, { mode: 0o600, flag: 'wx' });
                    await fs.rename(workbook, stagedFile);
                    staged = current;
                };
                const result = await syncFeishuRoster({ config, roster: current, signal, progress, sheet, saveSheet, stageSheet,
                    fetchImpl: this.fetchImpl, settings: this.settings });
                const last = {
                    key: dest.key, syncedAt: new Date().toISOString(), latest: current.latest,
                    modifiedAt: current.modifiedAt, sheets: result.sheets, shifts: result.shifts, hash: current.hash,
                    sheetUrl: result.sheetUrl, sheetIds: result.sheetIds
                };
                await fs.writeFile(workbook, current.bytes, { mode: 0o600, flag: 'wx' });
                await fs.writeFile(temporary, JSON.stringify(last), { mode: 0o600, flag: 'wx' });
                await fs.rename(workbook, path.join(this.cache, filename));
                await fs.rename(temporary, this.file);
                if (staged) await fs.rm(stagedFile, { force: true });
                staged = null;
            }
            job.state = 'completed';
            job.canRetry = false;
            job.message = sheet ? '原表、附件与班次已核对' : '原件与班次已核对';
        } finally {
            await Promise.allSettled([temporary, bindingFile, workbook, lock].map(file => fs.rm(file, { force: true })));
        }
    }

    stop(id) {
        if (this.job.state !== 'running' || id !== this.job.id) throw new Busy('任务已变化，请刷新状态。');
        this.job.message = '正在停止同步';
        this.job.state = 'stopping';
        this.controller.abort();
        return this.view();
    }

    async shutdown() {
        this.closed = true;
        this.pending = null;
        this.controller?.abort();
        await this.connect.shutdown();
        await this.operation;
    }
}

module.exports = { FeishuSync };
