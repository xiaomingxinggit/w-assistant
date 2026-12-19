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

test('八大人群按需挂载五维近三天对比，直接进入不渲染商品计划和素材卡片', async t => {
    const { page, upload } = await dashboard(t);
    const id = '7707204313541558315';
    const exposure = 'product_show_count_for_audience';
    const clicks = 'product_click_count_for_audience';
    const amount = 'total_pay_order_gmv_include_coupon_for_roi2';
    const report = (dimension, pairs, metric = exposure) => ({
        dimension, metric, totalCount: pairs.length,
        rows: pairs.map(([label, value]) => ({ key: label, label, value })),
        total: { value: pairs.reduce((sum, [, value]) => sum + value, 0) }
    });
    const groups = report('user_group_label_name', [['小镇青年', 60], ['Z世代', 40]]);
    const reports = [
        groups,
        report('age', [['31-40', 34], ['18-23', 28], ['24-30', 24], ['41-50', 8], ['51岁以上', 5], ['未知', 1]]),
        report('gender', [['女', 90], ['男', 10]]),
        report('province_name', [['河南', 14], ['安徽', 10]]),
        report('city_name', Array.from({ length: 126 }, (_, i) => ['城市' + (i + 1), 126 - i])),
        report('city_name', [['郑州', 3], ['合肥', 1]], clicks),
        report('age', [], clicks),
        report('gender', [['女', 14924721.26], ['男', 0]], amount)
    ];
    await upload('snapshots', {
        shop, kind: 'materials', data: {
            startDate: '2026-12-01', endDate: '2026-12-05',
            items: [{ id, name: '冬季短靴', metrics: { stat_cost_for_roi2: { Value: 200 } } },
                { id: '2', name: '旧素材', metrics: {} }, { id: '3', name: '无归档素材', metrics: {} }],
            audience: [{ id: '2', reports }],
            audienceTrendEndDate: '2026-12-04',
            dailyAudience: ['2026-12-02', '2026-12-03', '2026-12-04'].map((day, i) => ({
                date: day, items: [{ id, reports: reports.map((r, j) => j === 1 && i === 0
                    ? report('age', [['31-40', 30], ['18-23', 70]]) : r) }, { id: '2', reports: [groups] }]
            }))
        }
    });
    await page.click('#qianchuanTab');
    const results = page.locator('#qianchuanResults');
    const modal = page.locator('#qianchuanModal');
    const tab = name => modal.getByRole('tab', { name, exact: true });
    const panel = modal.getByRole('tabpanel', { name: '八大人群' });
    const dimension = name => panel.getByRole('button', { name, exact: true });
    const groupsInChart = panel.locator('.qc-audience-group');
    const detailCards = modal.locator('.qc-modal-kpi-grid, .qc-modal-section, .qc-trend-canvas');
    await results.getByRole('row').filter({ hasText: '冬季短靴' }).getByText('查看').click();
    assert.ok(await detailCards.count() > 1);
    assert.equal(await modal.getByRole('tab').count(), 2);
    await tab('八大人群').click();
    assert.equal(await detailCards.count(), 0);
    assert.equal(await modal.locator('[role=tabpanel]').count(), 1);
    assert.match(await panel.innerText(), /12\/02\s+12\/03\s+12\/04/);
    assert.equal(await groupsInChart.count(), 8);
    const group = name => groupsInChart.filter({ hasText: name }).first();
    await group('小镇青年').focus();
    assert.match(await panel.locator('.qc-audience-tooltip').innerText(), /60 次\s+60%/);
    await dimension('年龄').click();
    assert.equal(await groupsInChart.count(), 6);
    assert.match(await group('31-40').getAttribute('aria-label'), /12\/02 30 次\s+30%.*12\/04 34 次\s+34%.*\+4.0 个百分点/);
    await dimension('性别').click();
    assert.match(await group('女').getAttribute('aria-label'), /90 次\s+90%/);
    await dimension('省份').click();
    assert.match(await group('河南').getAttribute('aria-label'), /14 次\s+58.33%/);
    await dimension('城市').click();
    assert.equal(await groupsInChart.count(), 8);
    await dimension('下一页').click();
    assert.equal(await groupsInChart.first().locator('.qc-audience-group-name').innerText(), '城市9');
    await panel.getByRole('searchbox').fill('城市126');
    assert.equal(await groupsInChart.count(), 1);
    assert.match(await group('城市126').getAttribute('aria-label'), /1 次\s+0.01%/);
    const metric = modal.getByRole('combobox', { name: '人群指标' });
    await metric.selectOption(clicks);
    assert.match(await group('郑州').getAttribute('aria-label'), /3 次\s+75%/);
    await dimension('年龄').click();
    assert.match(await panel.innerText(), /暂无.*明细/);
    assert.equal(await groupsInChart.count(), 0);
    await metric.selectOption(amount);
    await dimension('性别').click();
    assert.match(await group('女').getAttribute('aria-label'), /¥14,924,721.26\s+100%/);
    assert.match(await group('男').getAttribute('aria-label'), /¥0.00\s+0%/);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.setViewportSize({ width: 1280, height: 800 });
    await tab('消耗与成交').click();
    assert.ok(await detailCards.count() > 1);
    assert.equal(await modal.locator('.qc-audience-panel').count(), 0);
    await page.keyboard.press('Escape');
    await results.getByRole('row').filter({ hasText: '冬季短靴' }).getByText('人群').click();
    assert.equal(await detailCards.count(), 0);
    await tab('消耗与成交').click();
    assert.match(await modal.innerText(), /关联计划 ID/);
    await page.keyboard.press('Escape');
    await page.click('[data-qianchuan-view="materials"]');
    await results.getByRole('row').filter({ hasText: '旧素材' }).getByText('详情').click();
    await tab('八大人群').click();
    assert.match(await panel.innerText(), /小镇青年/);
    await dimension('年龄').click();
    assert.match(await panel.innerText(), /完整人群.*重新采集/);
    assert.doesNotMatch(await panel.innerText(), /河南|城市126/);
    await page.keyboard.press('Escape');
    assert.equal(await results.getByRole('row').filter({ hasText: '无归档素材' }).getByText('人群').count(), 0);
    await modal.evaluate(el => {
        window.createdDetailCards = 0;
        new MutationObserver(records => {
            for (const record of records) {
                for (const node of record.addedNodes) {
                    const selector = '.qc-modal-kpi-grid, .qc-modal-section, .qc-trend-canvas';
                    if (node.matches?.(selector) || node.querySelector?.(selector)) window.createdDetailCards++;
                }
            }
        }).observe(el, { childList: true, subtree: true });
    });
    await results.getByRole('row').filter({ hasText: '冬季短靴' }).getByText('人群').click();
    assert.equal(await tab('八大人群').getAttribute('aria-selected'), 'true');
    assert.equal(await detailCards.count(), 0);
    assert.equal(await page.evaluate(() => window.createdDetailCards), 0);
    await tab('八大人群').press('ArrowLeft');
    assert.ok(await detailCards.count() > 1);
    assert.match(await modal.innerText(), /素材维度信息/);
    await tab('消耗与成交').press('ArrowRight');
    assert.equal(await detailCards.count(), 0);
    await upload('snapshots', { date: '2026-12-07', shop, kind: 'materials', data: {
        items: [{ id: '789', name: '次日素材', metrics: {} }]
    } });
    await results.getByText('次日素材').waitFor();
    assert.equal(await modal.isVisible(), false);
});

test('人群维度、翻页、空结果和空报告切换时，弹窗及图表位置保持稳定', async t => {
    const { page, upload } = await dashboard(t);
    const id = '7706352913820155967';
    const metric = 'product_show_count_for_audience';
    const reports = [
        ['user_group_label_name', ['小镇青年', 'Z世代']],
        ['age', ['18岁以下', '18-23', '24-30', '31-40', '41-50', '50岁以上']],
        ['gender', ['男', '女']],
        ['province_name', ['河南', '江苏', '广东', '广西', '浙江', '湖南', '辽宁', '吉林', '山东']],
        ['city_name', Array.from({ length: 19 }, (_, i) => '测试地区' + i)]
    ].map(([dimension, labels]) => ({ metric, dimension, rows: labels.map(label => ({ label, value: 10 })) }));
    reports.push({ metric: 'product_click_count_for_audience', dimension: 'city_name', rows: [] });
    await upload('snapshots', { shop, kind: 'materials', data: {
        items: [{ id, name: '人群对比素材', metrics: { stat_cost_for_roi2: { Value: 120 } } }],
        audienceTrendEndDate: '2026-12-05',
        dailyAudience: ['2026-12-03', '2026-12-04', '2026-12-05'].map(day => ({ date: day, items: [{ id, reports }] }))
    } });
    await page.click('#qianchuanTab');
    await page.getByRole('button', { name: '人群', exact: true }).click();
    const modal = page.locator('.qc-modal-card');
    const button = name => modal.getByRole('button', { name, exact: true });
    const indicator = modal.getByRole('combobox', { name: '人群指标' });
    const search = modal.getByRole('searchbox');
    const layout = () => modal.evaluate(card => {
        const rect = el => {
            const { top, height } = el.getBoundingClientRect();
            return [top, height];
        };
        const panel = card.querySelector('.qc-audience-panel');
        return {
            dialog: rect(card), controls: rect(panel.querySelector('.qc-audience-controls')),
            legend: rect(panel.querySelector('.qc-audience-legend')),
            plot: rect(panel.querySelector('.qc-audience-scale')), overflow: panel.scrollWidth > panel.clientWidth
        };
    });

    for (const viewport of [{ width: 1248, height: 1002 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        await indicator.selectOption(metric);
        await button('性别').click();
        const initial = await layout();
        assert.equal(initial.overflow, false);
        for (const name of ['年龄', '人群类型', '省份', '性别', '城市', '下一页']) {
            await button(name).click();
            assert.deepEqual(await layout(), initial, viewport.width + 'px ' + name);
        }
        await search.fill('测试地区18');
        assert.deepEqual(await layout(), initial);
        await search.fill('无匹配');
        await modal.getByText('未找到匹配地区').waitFor();
        assert.deepEqual((await layout()).dialog, initial.dialog);
        await indicator.selectOption('product_click_count_for_audience');
        await modal.getByText('千川暂无该指标的逐日明细').waitFor();
        assert.deepEqual((await layout()).dialog, initial.dialog);
    }
});

test('素材主页签切换和详情滚动保持弹窗与两个切换按钮原位', async t => {
    const { page, upload } = await dashboard(t);
    const id = '7706352913820155967';
    const reports = [{
        dimension: 'gender', metric: 'product_show_count_for_audience',
        rows: [{ label: '男', value: 56 }, { label: '女', value: 44 }]
    }];
    await upload('snapshots', {
        shop, kind: 'materials', data: {
            items: [{ id, name: '冬季防水保暖棉鞋'.repeat(8), metrics: { stat_cost_for_roi2: { Value: 120 } },
                dimensions: Object.fromEntries(Array.from({ length: 36 }, (_, i) => ['属性' + i, i])) }],
            audienceTrendEndDate: '2026-12-05',
            dailyAudience: ['2026-12-03', '2026-12-04', '2026-12-05'].map(day => ({ date: day, items: [{ id, reports }] }))
        }
    });
    await page.click('#qianchuanTab');
    const modal = page.locator('.qc-modal-card');
    const content = modal.getByRole('tabpanel');
    const performance = modal.getByRole('tab', { name: '消耗与成交' });
    const audience = modal.getByRole('tab', { name: '八大人群' });
    const layout = () => modal.evaluate(card => {
        const rect = el => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return { x, y, width, height };
        };
        return [card, ...card.querySelectorAll('[role=tab]')].map(rect);
    });
    for (const view of ['overview', 'materials']) {
        await page.click('[data-qianchuan-view="' + view + '"]');
        await page.getByRole('button', { name: '人群', exact: true }).click();
        await modal.getByRole('button', { name: '性别' }).click();
        for (const viewport of [{ width: 1184, height: 916 }, { width: 390, height: 844 }]) {
            await page.setViewportSize(viewport);
            const before = await layout();
            await performance.click();
            assert.deepEqual(await layout(), before, view + ' 切换到消耗与成交');
            if (view === 'materials') {
                const scrollTop = await content.evaluate(el => {
                    el.scrollTop = el.scrollHeight;
                    return el.scrollTop;
                });
                assert.ok(scrollTop > 0);
                assert.deepEqual(await layout(), before, '滚动详情时保留页签');
            }
            await audience.click();
            assert.deepEqual(await layout(), before, view + ' 返回八大人群');
            assert.equal(await content.evaluate(el => el.scrollTop), 0);
            assert.equal(await content.locator('.qc-modal-section, .qc-modal-kpi-grid, canvas').count(), 0);
            assert.equal(await content.getByRole('button', { name: '性别' }).getAttribute('aria-pressed'), 'true');
        }
        await page.keyboard.press('Escape');
    }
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
