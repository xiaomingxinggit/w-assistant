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
    test('Windows 打包产物使用内置 Playwright，榜单重启后可读取', { skip: process.platform !== 'win32' }, () => {
        const exe = path.resolve(__dirname, '../dist/win-unpacked/w-小助手.exe');
        assert.ok(fs.existsSync(exe), '请先在 backend 目录执行 npm run build:win');
        const result = spawnSync(exe, [__filename], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 20000, encoding: 'utf8'
        });
        assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    });
}
