const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');

const date = '2026-12-06';
const shop = 'chikoku官方旗舰店';

async function dashboard(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w-assistant-script-sync-'));
    const server = new CollectorServer({ port: 0, dataDir: dir, settingsDir: dir });
    let browser;
    t.after(async () => {
        await browser?.close();
        await new Promise(resolve => server.stop(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const { port } = await new Promise((resolve, reject) => {
        server.start((error, address) => error ? reject(error) : resolve(address));
    });
    const base = 'http://127.0.0.1:' + port;
    browser = await chromium.launch({
        channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking']
    });
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    await page.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    await page.goto(base);

    async function upload(endpoint, snapshot) {
        const response = await fetch(base + '/api/qianchuan/' + endpoint, {
            method: 'POST',
            headers: { Origin: 'https://qianchuan.jinritemai.com', 'Content-Type': 'application/json' },
            body: JSON.stringify({ date, collectedAt: date + 'T04:00:00.000Z', ...snapshot })
        });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).saved, true);
    }
    return { page, upload };
}

test('油猴上传商品素材后，停留在乘方商品页可直接看到新归档', async t => {
    const { page, upload } = await dashboard(t);
    await page.click('#qianchuanTab');
    await page.getByText('暂无千川归档。', { exact: true }).waitFor();
    await upload('snapshots', {
        shop, kind: 'materials',
        data: { items: [{ id: '123456789', name: '油猴上传的商品素材', metrics: {} }] }
    });
    await page.locator('#qianchuanResults').getByText('油猴上传的商品素材').waitFor();
    assert.equal(await page.inputValue('#qianchuanDate'), date);
});

test('油猴上传直播业绩后，业绩计算自动载入明细并保留手选 CSV', async t => {
    const { page, upload } = await dashboard(t);
    const loaded = page.waitForResponse(response => response.url().endsWith('/api/qianchuan/live-performance'));
    await page.click('#performanceTab');
    await (await loaded).finished();
    const files = page.locator('#wp-detail-files');
    const manual = files.locator('label').filter({ hasText: shop });
    await manual.locator('input').setInputFiles({
        name: '手选.csv', mimeType: 'text/csv', buffer: Buffer.from('日期,时段,消耗,GMV\n' + date + ',9,10,100')
    });
    const data = {
        startDate: date, endDate: date,
        rows: [{ date, time: '09:00:00', cost: 5, gmv: 50, refundRate1h: 0 }]
    };
    await upload('live-performance', { shop, data });
    const other = 'chikoku鞋类旗舰店';
    await upload('live-performance', { shop: other, data });
    await files.getByText(`已同步 ${other}_${date}_${date}.csv`, { exact: true }).waitFor();
    assert.equal(await manual.locator('[data-wp-file-name]').textContent(), '手选.csv');
});
