const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { acquireLock } = require('../../storage/settings');
const { ReportError } = require('../qianchuan-browser/network');

const root = settings => path.join(settings.directory, 'live-archive');

async function read(file) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) {
        if (error.code === 'ENOENT') return null;
        throw new ReportError('无法读取直播大屏归档，请检查本机设置目录。');
    }
}

async function save(file, data) {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
        await fs.writeFile(temporary, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, file);
    } finally {
        await fs.rm(temporary, { force: true });
    }
}

async function locked(file, run) {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    try { await acquireLock(file); }
    catch { throw new ReportError('本机正在同步直播大屏，请稍后重试。'); }
    try { return await run(); }
    finally { await fs.rm(file, { force: true }); }
}

module.exports = { root, read, save, locked };
