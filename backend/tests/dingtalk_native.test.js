const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { compileRoster } = require('../scripts/build-roster');

test('原生助手在隔离窗口和合成文档上核验排班、下载与清理', { skip: process.platform !== 'win32' }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-roster-native-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 5 }));
    const program = path.join(directory, 'RosterTests.exe');
    await compileRoster(program, undefined, '/main:RosterTests', path.join(__dirname, 'DingTalkTests.cs'));
    for (const mode of ['contracts', 'layout']) {
        const result = spawnSync(program, [mode], { cwd: directory, windowsHide: true, timeout: 12000, encoding: 'utf8' });
        assert.equal(result.status, 0, result.error?.message || result.stdout + result.stderr);
        assert.equal(result.stdout.trim(), 'OK');
    }
});
