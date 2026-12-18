const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx-js-style');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');
const { shops } = require('../src/collector/qianchuan-browser/shop');
const { ReportError } = require('../src/collector/qianchuan-browser/network');

function workbook(name, valid = true, date = '2025-02-03') {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['说明']]), '说明');
    if (valid) {
        const rows = [['', date], ['直播号', shops[0]], ['时间安排', '主播', '中控'],
            ['', '小林 09:00-10:00'], ['', '兼职小林 10:00-11:00']];
        XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
    }
    return XLSX.write(book, { bookType: 'xlsx', type: 'buffer' });
}

async function dashboard(t, downloadRoster, { beforeStart, beforeCollect } = {}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-schedule-e2e-'));
    const actions = [];
    const server = new CollectorServer({
        port: 0, dataDir: dir, settingsDir: dir,
        browserCollection: {
            async downloadRoster(file, context) {
                actions.push('钉钉');
                await downloadRoster(file, context);
            },
            async connect() {
                actions.push('千川');
                return { page: {}, enter: async () => {}, close: async () => {} };
            },
            async openShops() {
                return { order: shops, select: async () => ({ account: 'test', verify: async () => {} }), restore: async () => {} };
            },
            async performance({ job, shop }) {
                await beforeCollect?.(shop);
                actions.push(shop);
                const { startDate, endDate } = job;
                const rows = [{ date: '2025-02-03', time: '10:00:00', cost: 10, gmv: 120, refundRate1h: 0 }];
                return { performance: { startDate, endDate, rows } };
            }
        }
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    let browser;
    t.after(async () => {
        await browser?.close();
        await new Promise(resolve => server.stop(resolve));
        await fs.rm(dir, { recursive: true, force: true });
    });
    browser = await chromium.launch({ channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    t.after(() => assert.deepEqual(errors, []));
    page.setDefaultTimeout(6500);
    await page.goto('http://127.0.0.1:' + port + '/#performance');
    await page.locator('#performanceTab').click();
    await page.locator('#performanceCollectionOptions').click();
    await page.locator('#collectionMonth').fill('2025-02');
    await beforeStart?.(page, server);
    await page.locator('#openPerformanceCollection').click();
    return { page, actions, dir };
}

test('自动采集带入钉钉排班和三店明细，汇总、兼职计费和刷新共用原件', async t => {
    const { page, actions } = await dashboard(t, file => fs.writeFile(file, workbook('二月班次')));
    await page.locator('#collectionProgress[data-state="completed"]').waitFor();
    assert.deepEqual(actions, ['钉钉', '千川', ...shops]);
    const label = page.locator('.wp-schedule-fields [data-wp-file-name]');
    await label.filter({ hasText: '全新直播间排班表.xlsx' }).waitFor();
    assert.equal(await page.inputValue('#wp-schedule-sheet'), '二月班次');
    await page.locator('#wp-vault-count').filter({ hasText: '3 / 3' }).waitFor();
    await page.locator('#wp-stores-tab').click();
    await page.locator('button[value="calculate"]').click();
    await page.locator('#wp-report-status').filter({ hasText: '已生成' }).waitFor();
    await page.locator('#wp-parttime-tab').click();
    await page.locator('#wp-parttime-content').filter({ hasText: '小林' }).waitFor();
    await page.reload();
    await page.locator('#performanceTab').click();
    await label.filter({ hasText: '全新直播间排班表.xlsx' }).waitFor();
    await page.locator('#wp-reset').click();
    await page.locator('#qianchuanTab').click();
    await page.locator('#performanceTab').click();
    assert.equal(await page.inputValue('#wp-schedule-sheet'), '');
    assert.equal(await page.locator('#wp-schedule-sheet').isDisabled(), true);
});

test('千川暂停时排班文件变更，同一任务继续后使用再次校验的新版', async t => {
    let pause = true, downloads = 0;
    const { page, dir } = await dashboard(t, file => fs.writeFile(file, workbook(++downloads === 1 ? '初版' : '改班')), {
        beforeCollect() { if (pause) throw new ReportError('模拟千川暂停'); }
    });
    await page.locator('#collectionResume').waitFor();
    await page.locator('#wp-schedule-sheet option[value="初版"]').waitFor({ state: 'attached' });
    await fs.writeFile(path.join(dir, '全新直播间排班表.xlsx'), workbook('其他窗口'));
    pause = false;
    await page.locator('#collectionResume').click();
    await page.locator('#collectionProgress[data-state="completed"]').waitFor();
    assert.equal(downloads, 2);
    await page.locator('#wp-schedule-sheet option[value="改班"]').waitFor({ state: 'attached', timeout: 2000 });
    assert.equal(await page.inputValue('#wp-schedule-sheet'), '改班');
});

test('钉钉失败后，空表不能接续，手动拖入有效排班再继续只采集千川', async t => {
    const { page, actions, dir } = await dashboard(t, () => { throw new ReportError('未找到钉钉主窗口'); });
    await page.locator('#collectionResume').waitFor();
    assert.deepEqual(actions, ['钉钉']);
    assert.match(await page.textContent('#collectionMessage'), /上传|手动/);
    await page.locator('#wp-schedule-file').setInputFiles({
        name: '错误.xlsx', mimeType: 'application/octet-stream', buffer: workbook('无', false)
    });
    await page.locator('#wp-report-status[data-error]').waitFor();
    assert.equal(await page.isDisabled('#collectionResume'), true);
    await page.locator('#wp-schedule-file').setInputFiles({
        name: '其他月份.xlsx', mimeType: 'application/octet-stream', buffer: workbook('其他月份', true, '2025-03-05')
    });
    await page.locator('#wp-schedule-sheet option').filter({ hasText: '其他月份' }).waitFor({ state: 'attached' });
    await page.locator('#wp-report-status').filter({ hasText: '采集区间' }).waitFor();
    assert.equal(await page.isDisabled('#collectionResume'), true);
    await page.locator('.wp-schedule-fields .wp-upload').evaluate((label, bytes) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([new Uint8Array(bytes)], '手选.xlsx'));
        label.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
    }, [...workbook('手选排班')]);
    await page.locator('#collectionMessage').filter({ hasText: '已选择排班表' }).waitFor();
    await page.selectOption('#wp-schedule-sheet', '说明');
    assert.equal(await page.isDisabled('#collectionResume'), true);
    await page.selectOption('#wp-schedule-sheet', '手选排班');
    await page.locator('#collectionResume').click();
    await page.locator('#collectionProgress[data-state="completed"]').waitFor();
    assert.deepEqual(actions, ['钉钉', '千川', ...shops]);
    assert.equal(await page.inputValue('#wp-schedule-sheet'), '手选排班');
    await assert.rejects(fs.access(path.join(dir, '全新直播间排班表.xlsx')), { code: 'ENOENT' });
});

test('清空不合格的手动排班后点击继续，重试钉钉并带入新表', async t => {
    let attempts = 0;
    const { page, actions } = await dashboard(t, async file => {
        if (++attempts === 1) throw new ReportError('钉钉未登录');
        await fs.writeFile(file, workbook('重试成功'));
    });
    await page.locator('#collectionResume').waitFor();
    await page.locator('#wp-schedule-file').setInputFiles({
        name: '无效表.xlsx', mimeType: 'application/octet-stream', buffer: workbook('无', false)
    });
    await page.locator('#wp-report-status[data-error]').waitFor();
    await page.locator('#wp-reset').click();
    await page.locator('#collectionResume').click();
    await page.locator('#collectionProgress[data-state="completed"]').waitFor();
    assert.deepEqual(actions, ['钉钉', '钉钉', '千川', ...shops]);
    await page.locator('#wp-schedule-sheet:not(:disabled)').waitFor();
    assert.equal(await page.inputValue('#wp-schedule-sheet'), '重试成功');
});

test('历史任务优先带入本次月份的三店明细，采集中切到兼职计费也能收到新金额', async t => {
    const release = Promise.withResolvers();
    t.after(() => release.resolve());
    const { page } = await dashboard(t, file => fs.writeFile(file, workbook('二月')), {
        beforeStart(page, server) {
            server.store.livePerformance.save({
                date: '2025-03-01', shop: shops[0], collectedAt: '2025-03-03T00:00:00Z',
                data: { startDate: '2025-03-01', endDate: '2025-03-02',
                    rows: [{ date: '2025-03-01', time: '10:00:00', cost: 1, gmv: 33, refundRate1h: 0 }] }
            });
        },
        beforeCollect: () => release.promise
    });
    await page.locator('#wp-schedule-sheet:not(:disabled)').waitFor();
    await page.locator('#wp-parttime-tab').click();
    await page.locator('#wp-parttime-content').filter({ hasText: '小林' }).waitFor();
    release.resolve();
    await page.locator('#collectionProgress[data-state="completed"]').waitFor();
    await page.locator('#wp-parttime-amounts').filter({ hasText: '120.00' }).waitFor();
    await page.locator('#wp-report-tab').click();
    assert.equal(await page.textContent('#wp-vault-count'), '3 / 3');
    assert.match(await page.textContent('#wp-vault-results'), /2025-02-01_2025-03-01/);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('qianchuan:archive', { detail: { type: 'performance' } })));
    await page.locator('#wp-vault-results').filter({ hasText: '2025-03-01_2025-03-02' }).waitFor();
});

test('同步原件尚在传输时，手动切换已有文件的工作表不会被迟到响应还原', async t => {
    const fetched = Promise.withResolvers();
    const release = Promise.withResolvers();
    t.after(() => release.resolve());
    const { page } = await dashboard(t, file => fs.writeFile(file, workbook('自动排班')), {
        async beforeStart(page) {
            await page.locator('#wp-schedule-file').setInputFiles({
                name: '个人选择.xlsx', mimeType: 'application/octet-stream', buffer: workbook('我的排班')
            });
            await page.locator('#wp-schedule-sheet:not(:disabled)').waitFor();
            await page.route('**/collection/schedule', async route => {
                const response = await route.fetch();
                fetched.resolve();
                await release.promise;
                await route.fulfill({ response });
            });
        }
    });
    await page.locator('#collectionProgress[data-state="completed"]').waitFor();
    await fetched.promise;
    await page.selectOption('#wp-schedule-sheet', '我的排班');
    const received = page.waitForResponse(response => response.url().endsWith('/collection/schedule'));
    release.resolve();
    await (await received).finished();
    await page.waitForTimeout(200);
    assert.equal(await page.inputValue('#wp-schedule-sheet'), '我的排班');
    assert.match(await page.textContent('.wp-schedule-fields .wp-upload'), /个人选择/);
});
