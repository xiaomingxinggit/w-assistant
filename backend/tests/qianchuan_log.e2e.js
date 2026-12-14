const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const { BrowserOperations } = require('../src/collector/browser-operations');
const { CollectionTasks } = require('../src/collector/qianchuan-browser/tasks');
const { shops } = require('../src/collector/qianchuan-browser/shop');
const { paths } = require('../src/collector/qianchuan-browser/network');

test('单日单并发的素材查询被重置时，记录 Chrome 错误码和程序关页顺序', async t => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-report-log-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const browser = await chromium.launch({
        channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking']
    });
    t.after(() => browser.close());
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const request = {
        DataSetKey: 'roi2_video_material_analysis', reqFrom: 'roi2_material_list',
        Filters: { Conditions: [
            { Field: 'marketing_goal', Values: ['1'] }, { Field: 'material_type', Values: ['3'] }
        ] },
        private: 'secret-body'
    };
    await context.route('**/*', route => {
        if (route.request().isNavigationRequest()) return route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<div class="qc-navigator-account"><span class="shop-name">测试</span></div>
                <button role="tab" aria-selected="true">视频素材</button>
                <label><input type="radio" checked>推商品</label>
                <script>fetch('${paths.material}?aavid=secret-account&token=secret-token', {
                    method: 'POST', headers: {'Content-Type':'application/json', 'x-csrftoken':'secret-header'},
                    body: JSON.stringify(${JSON.stringify(request)})
                })</script>`
        });
        if (route.request().method() !== 'POST') return route.abort();
        if (route.request().postDataJSON().PageParams) return route.abort('connectionreset');
        return route.fulfill({ json: { status_code: '0', data: 'secret-response' } });
    });
    const operations = new BrowserOperations(dataDir, async () => ({
        page: await context.newPage(),
        async enter() { this.page = await context.newPage(); },
        close: () => context.close()
    }));
    const tasks = new CollectionTasks({ dataDir, qianchuan: { clearRevision: 0 } }, operations, {
        openShops: async () => ({
            order: shops, select: async () => ({ account: 'secret-account', verify: async () => {} })
        })
    });
    const date = '2026-12-12';
    tasks.start({ type: 'products', date, startDate: date, endDate: date, audienceScope: 'groups', concurrency: 1 });
    for (let i = 0; tasks.state === 'running' && i < 300; i++) await delay(25);
    assert.equal(tasks.state, 'paused');
    assert.equal(tasks.message, '千川查询失败（HTTP 无响应）');
    const text = fs.readFileSync(path.join(dataDir, 'logs', 'qianchuan.log'), 'utf8');
    assert.doesNotMatch(text, /secret-|[?]aavid|x-csrftoken/);
    const rows = text.trim().split('\n').map(line => JSON.parse(line));
    const failure = rows.find(row => row.networkError === 'net::ERR_CONNECTION_RESET');
    assert.ok(failure, text);
    assert.equal(failure.stage, '推商品素材');
    assert.equal(failure.source, 'replay');
    assert.equal(failure.status, 0);
    assert.equal(failure.offset, 0);
    assert.ok(rows.indexOf(failure) < rows.findIndex(row => row.event === 'session_close'));
    assert.ok(rows.some(row => row.event === 'page_closed' && row.closing && row.page === 'qianchuan'));
    assert.equal(rows.at(-1).event, 'paused');
});
