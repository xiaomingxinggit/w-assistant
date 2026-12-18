const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const XLSX = require('xlsx-js-style');

function workbook(date, modified, person = '小林', store = 'chikoku鞋类旗舰店', role = '主播') {
    const book = XLSX.utils.book_new();
    if (modified) book.Props = { ModifiedDate: new Date(modified) };
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['说明']]), '说明');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        [null, date], ['直播号', store], ['时间安排', role, '中控'],
        ['', person + ' 23:00-01:00', '小王 23:00-01:00']
    ]), '排班');
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

async function fixture(t) {
    const { syncRoster, readSavedRoster } = require('../src/collector/dingtalk-roster');
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-roster-'));
    t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
    const controller = new AbortController();
    const sync = (download, attempts = 1, job) => syncRoster({
        dataDir, download, signal: controller.signal, progress() {}, attempts, interval: 10, job
    });
    return { dataDir, sync, controller, read: () => readSavedRoster(dataDir) };
}

test('排班只读取本次唯一的下载路径，等文件写完后保存原件并清理临时文件', async t => {
    const { dataDir, sync, read } = await fixture(t);
    assert.equal(await read(), null);
    const bytes = workbook('2026-12-05');
    const paths = [];
    const saved = await sync(async file => {
        paths.push(file);
        assert.notEqual(path.dirname(file), dataDir);
        assert.match(path.basename(file), /^roster-[a-f0-9]{32}\.xlsx$/);
        await fs.writeFile(file, bytes.subarray(0, 100));
        setTimeout(() => fs.writeFile(file, bytes), 35);
    }, 20);
    assert.equal(saved.sameContent, false);
    assert.deepEqual((await read()).bytes, bytes);
    const updated = await sync(file => {
        paths.push(file);
        return fs.writeFile(file, bytes);
    });
    assert.equal(updated.sameContent, true);
    assert.notEqual(paths[0], paths[1]);
    for (const file of paths) await assert.rejects(fs.access(file), { code: 'ENOENT' });
    assert.deepEqual(await fs.readdir(dataDir), ['全新直播间排班表.xlsx']);
});

test('缺失、损坏、无有效主播排班或版本倒退均保留原表', async t => {
    const { dataDir, sync, read } = await fixture(t);
    const original = workbook('2026-12-05', '2026-12-05T04:00:00Z');
    await fs.writeFile(path.join(dataDir, '全新直播间排班表.xlsx'), original);
    await assert.rejects(sync(async () => {}), /本次下载/);
    for (const [bytes, reason] of [
        [Buffer.from('PK'), /工作簿/],
        [workbook('2026-12-05', null, '休息'), /主播班次/],
        [workbook('2026-12-05', null, '小林', '其他店铺'), /主播班次/],
        [workbook('2026-12-05', null, '小林', 'chikoku鞋类旗舰店', '中控'), /主播班次/],
        [workbook('2026-11-30'), /月份/],
        [workbook('2026-12-06', '2026-12-04T04:00:00Z'), /修改时间/]
    ]) {
        await assert.rejects(sync(file => fs.writeFile(file, bytes)), reason);
        assert.deepEqual((await read()).bytes, original);
    }
});

test('仅有其他时段排班时拒绝误用，历史月份次月首日仅供跨夜班使用', async t => {
    const { sync, read } = await fixture(t);
    const job = { startDate: '2026-11-01', endDate: '2026-12-01' };
    const write = date => file => fs.writeFile(file, workbook(date));
    await assert.rejects(sync(write('2026-12-01'), 1, job), /采集区间/);
    await assert.rejects(sync(write('2026-12-05'), 1, job), /采集区间/);
    assert.equal(await read(), null);
    await sync(write('2026-11-30'), 1, job);
    assert.equal((await read()).latest, '2026-11');
});

test('停止时忽略迟到的另存为结果，不覆盖上次排班', async t => {
    const { sync, read, controller } = await fixture(t);
    const original = workbook('2026-11-01');
    await sync(file => fs.writeFile(file, original));
    let staging;
    await assert.rejects(sync(async file => {
        staging = file;
        controller.abort();
        await fs.writeFile(file, workbook('2026-12-05'));
    }), { name: 'AbortError' });
    assert.deepEqual((await read()).bytes, original);
    await assert.rejects(fs.access(staging), { code: 'ENOENT' });
});

test('Windows 下载组件拒绝非本次文件名和任意路径，未启动钉钉', { skip: process.platform !== 'win32' }, async () => {
    const { buildRoster } = require('../scripts/build-roster');
    const exe = await buildRoster();
    for (const name of ['other.xlsx', '..\\roster-' + '0'.repeat(32) + '.xlsx']) {
        const result = spawnSync(exe, [name], { windowsHide: true, encoding: 'utf8', timeout: 5000 });
        assert.equal(result.status, 1, result.error?.message || result.stderr);
        assert.match(result.stdout, /^ERROR 下载文件名无效/);
    }
});
