const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

if (process.versions.electron) {
    const archive = path.join(process.resourcesPath, 'app.asar');
    const load = createRequire(path.join(archive, 'src/collector/qianchuan-browser/connection.js'));
    const driver = load.resolve('playwright-core');
    assert.ok(driver.startsWith(archive + path.sep), 'Playwright 必须从桌面包内加载');
    assert.equal(typeof load('playwright-core').chromium.connectOverCDP, 'function');
    const { rosterSheets } = load('../../presentation/renderer/performance/calculation');
    const XLSX = load('xlsx-js-style/dist/xlsx.bundle.js');
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        ['', '2026-12-01'], ['直播号', 'chikoku官方旗舰店'], ['', '主播'], ['', '小林 12:00-13:00']
    ]), '排班');
    assert.deepEqual(rosterSheets(book), { latest: '2026-12', sheets: ['排班'] });
    const data = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
    assert.equal(load('../feishu-roster').rosterRecords(data)[0].单元格, 'B4');
    assert.equal(typeof load('../feishu-sync').FeishuSync, 'function');
    assert.equal(typeof load('../live-archive/tasks').LiveArchive, 'function');
    assert.ok(fs.existsSync(path.join(archive, 'src/presentation/renderer/feishu-live.js')));
    assert.ok(fs.existsSync(path.join(archive, 'src/presentation/renderer/feishu-live.css')));
    assert.equal(typeof load('../feishu-sheet').syncSheet, 'function');
    assert.equal(typeof load('exceljs/dist/exceljs.min.js').Workbook, 'function');
    assert.ok(fs.existsSync(path.join(archive, 'src/presentation/renderer/feishu-grid.js')));
    const { downloadRoster } = load('../dingtalk-download');
    assert.rejects(downloadRoster('invalid.xlsx', { signal: new AbortController().signal, progress() {} }),
        /下载文件名无效/).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
    const { IndustryReports } = load('../../storage/industry');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'desktop-ranking-'));
    try {
        const store = new IndustryReports(dir);
        const report = {
            kind: 'merchant', period: '近1天', carrier: '不限',
            columns: ['店铺名称', '店铺ID'], rows: [{ label: '1', values: ['鞋店', '10001'] }]
        };
        const id = store.save(report);
        store.close();
        const reopened = new IndustryReports(dir);
        try {
            assert.equal(reopened.list()[0].id, id);
            assert.deepEqual(reopened.read(id), { id, ...report });
        } finally {
            reopened.close();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
} else {
    const test = require('node:test');
    const { spawnSync } = require('node:child_process');
    test('Windows 包内置 Playwright、钉钉排班与飞书同步，榜单重启后可读取', { skip: process.platform !== 'win32' }, () => {
        const exe = path.resolve(__dirname, '../dist/win-unpacked/w-小助手.exe');
        assert.ok(fs.existsSync(exe), '请先在 backend 目录执行 npm run build:win');
        const result = spawnSync(exe, [__filename], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 20000, encoding: 'utf8'
        });
        assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    });
}
