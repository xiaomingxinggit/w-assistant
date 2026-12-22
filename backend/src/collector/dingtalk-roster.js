const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { ReportError } = require('./qianchuan-browser/network');

const filename = '全新直播间排班表.xlsx';
const maxSize = 24 * 1024 * 1024;
class InvalidWorkbook extends ReportError {}

function inspectWorkbook(bytes, job) {
    const XLSX = require('xlsx-js-style/dist/xlsx.bundle.js');
    const { rosterSheets } = require('../presentation/renderer/performance/calculation');
    let modifiedAt, roster;
    try {
        if (bytes.length < 128 || bytes.readUInt32LE() !== 0x04034b50) throw new Error();
        const book = XLSX.read(bytes.subarray(), { type: 'buffer', cellHTML: false, cellFormula: false, cellText: false });
        modifiedAt = book.Props?.ModifiedDate?.getTime();
        roster = rosterSheets(book, job);
    } catch {
        throw new InvalidWorkbook('无法读取排班工作簿，请确认文件完整且未加密。');
    }
    if (!roster.latest) throw new ReportError('没有识别到三店的主播班次，请检查排班日期和直播号。');
    return { ...roster, modifiedAt };
}

async function readComplete(file, job) {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.size > maxSize) throw new ReportError('排班表异常或超过 24 MB。');
    const bytes = await fs.readFile(file);
    const after = await fs.lstat(file);
    if (bytes.length !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs) {
        throw new ReportError('排班表仍在写入，请稍后继续。');
    }
    return { bytes, hash: createHash('sha256').update(bytes).digest('hex'), ...inspectWorkbook(bytes, job) };
}

async function readSavedRoster(dataDir, { recover = false, job } = {}) {
    try {
        return await readComplete(path.join(dataDir, filename), job);
    } catch (error) {
        if (error.code === 'ENOENT' || (recover && error instanceof InvalidWorkbook)) return null;
        if (error instanceof ReportError) throw error;
        throw new ReportError('无法读取已保存的排班表，请检查数据目录。');
    }
}

async function syncRoster({ dataDir, download, signal, progress, job, attempts = 35, interval = 300 }) {
    const name = 'roster-' + randomUUID().replaceAll('-', '') + '.xlsx';
    const staging = path.join(os.tmpdir(), 'w-assistant', 'roster', name);
    const ready = path.join(dataDir, name + '.tmp');
    try {
        signal.throwIfAborted();
        await fs.mkdir(path.dirname(staging), { recursive: true });
        signal.throwIfAborted();
        await download(staging, { signal, progress });
        // 钉钉确认另存为后仍会异步写入，只接受本次独有路径上的完整原件。
        let fresh;
        for (let i = 0; i < attempts; i++) {
            await delay(interval, undefined, { signal });
            try {
                fresh = await readComplete(staging, job);
                break;
            } catch (error) {
                if (i + 1 === attempts) {
                    if (error instanceof ReportError) throw error;
                    throw new ReportError('未取得本次下载的排班表，请检查钉钉后继续。');
                }
            }
        }
        if (!fresh.sheets.length) throw new ReportError('排班表没有采集区间内的主播班次。');
        const previous = await readSavedRoster(dataDir, { recover: true });
        if (previous && fresh.latest < previous.latest) {
            throw new ReportError('下载的排班月份早于本地副本，已保留原表。');
        }
        if (previous && fresh.latest === previous.latest && Number.isFinite(previous.modifiedAt) &&
            Number.isFinite(fresh.modifiedAt) && fresh.modifiedAt < previous.modifiedAt) {
            throw new ReportError('下载的排班表修改时间早于本地副本，已保留原表。');
        }
        signal.throwIfAborted();
        const sameContent = fresh.hash === previous?.hash;
        if (!sameContent) {
            await fs.writeFile(ready, fresh.bytes, { flag: 'wx', mode: 0o600, signal });
            signal.throwIfAborted();
            await fs.rename(ready, path.join(dataDir, filename));
        }
        return { hash: fresh.hash, sameContent, roster: fresh };
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ReportError) throw error;
        throw new ReportError('无法同步钉钉排班，请关闭占用原表的程序并检查目录权限。');
    } finally {
        await Promise.allSettled([fs.rm(ready, { force: true }), fs.rm(staging, { force: true })]);
    }
}

module.exports = { filename, inspectWorkbook, readSavedRoster, syncRoster };
