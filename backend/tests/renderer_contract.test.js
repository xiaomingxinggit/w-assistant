const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rendererPath = path.resolve(__dirname, '../src/presentation/renderer/index.html');

function loadRendererRuntime() {
    const html = fs.readFileSync(rendererPath, 'utf8');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const tableBody = { addEventListener() {} };
    const context = {
        document: {
            documentElement: { setAttribute() {} },
            getElementById(id) {
                return id === 'tableBody' ? tableBody : null;
            },
            querySelectorAll() {
                return [];
            }
        },
        window: { addEventListener() {} },
        localStorage: {
            getItem() { return null; },
            setItem() {}
        },
        console,
        setTimeout,
        clearTimeout,
        encodeURIComponent,
        decodeURIComponent
    };

    assert.ok(scripts.length > 0);
    vm.createContext(context);
    vm.runInContext(scripts.at(-1)[1], context);
    return context;
}

test('product rows use their own hourly collection timestamp', () => {
    const html = fs.readFileSync(rendererPath, 'utf8');

    assert.match(html,
        /const productTimeStr = formatOptionalTime\(room\.productList\?\.collection\?\.observedAtIso\);/);
    assert.match(html,
        /<div class="val-time">\$\{productTimeStr\}<\/div>/);
});

test('top bar exposes backend-controlled immediate refresh with visible request states', () => {
    const html = fs.readFileSync(rendererPath, 'utf8');

    assert.match(html, /id="refreshNowBtn"[^>]*onclick="requestImmediateRefresh\(\)"/);
    assert.match(html, /<span id="refreshNowLabel">立即刷新<\/span>/);
    assert.match(html, /fetch\('\/api\/control\/refresh'/);
    assert.match(html, /setRefreshButtonState\('loading', '下发中'\)/);
    assert.match(html, /async function waitForRefreshCompletion\(refreshRequestId, targetCount\)/);
    assert.match(html, /fetch\('\/api\/control\/refresh', \{ cache: 'no-store' \}\)/);
    assert.match(html, /setRefreshButtonState\('success', '刷新完成'\)/);
    assert.match(html, /showRefreshToast\('success', '刷新完成'\)/);
    assert.match(html, /仍有 \$\{pendingCount\} 个直播间未回传新数据/);
    assert.match(html, /直播缓存已清空，暂无在线直播间/);
    assert.match(html, /setRefreshButtonState\('error', '刷新失败'\)/);
    assert.match(html, /setRefreshButtonState\('idle', '立即刷新'\)/);
});

test('product row hover does not animate the rebuilt outer card background', () => {
    const html = fs.readFileSync(rendererPath, 'utf8');
    const outerRowRule = html.match(/table\.monitoring-table > tbody > tr \{([^}]*)\}/s);

    assert.ok(outerRowRule);
    assert.doesNotMatch(outerRowRule[1], /transition/);
    assert.doesNotMatch(html, /table\.monitoring-table tbody tr:hover/);
    assert.match(html, /\.main-row \{[^}]*transition: border-left-color 0\.2s ease;/s);
    assert.match(html, /table\.product-subtable > tbody > tr:hover/);
});

test('product list defaults to cumulative payment descending without mutating source data', () => {
    const runtime = loadRendererRuntime();
    const products = [
        { productName: '低', product_pay_amount_yuan: 10 },
        { productName: '高', product_pay_amount_yuan: 30 },
        { productName: '中', product_pay_amount_yuan: 20 }
    ];

    const sorted = runtime.sortProducts(products);

    assert.deepEqual(Array.from(sorted, product => product.productName), ['高', '中', '低']);
    assert.deepEqual(products.map(product => product.productName), ['低', '高', '中']);
});

test('custom product sorting keeps missing values last and equal values stable', () => {
    const runtime = loadRendererRuntime();
    const products = [
        { productName: '缺失一', product_click_users_count: null },
        { productName: '相等一', product_click_users_count: 2 },
        { productName: '相等二', product_click_users_count: '2' },
        { productName: '最低', product_click_users_count: 1 },
        { productName: '缺失二' },
        { productName: '无效', product_click_users_count: Number.POSITIVE_INFINITY }
    ];

    const sorted = runtime.sortProducts(products, {
        key: 'product_click_users_count',
        direction: 'asc'
    });

    assert.deepEqual(Array.from(sorted, product => product.productName), [
        '最低', '相等一', '相等二', '缺失一', '缺失二', '无效'
    ]);
});

test('product sort toggles the active column and starts a new column descending', () => {
    const runtime = loadRendererRuntime();

    const ascending = runtime.getNextProductSort({
        key: 'product_pay_amount_yuan',
        direction: 'desc'
    }, 'product_pay_amount_yuan');
    const newColumn = runtime.getNextProductSort(ascending, 'product_click_users_count');

    assert.deepEqual(JSON.parse(JSON.stringify(ascending)), {
        key: 'product_pay_amount_yuan',
        direction: 'asc'
    });
    assert.deepEqual(JSON.parse(JSON.stringify(newColumn)), {
        key: 'product_click_users_count',
        direction: 'desc'
    });
});

test('all six product metrics expose accessible sort controls', () => {
    const html = fs.readFileSync(rendererPath, 'utf8');
    const sortKeys = [
        'product_pay_amount_yuan',
        'product_show_users_count',
        'product_click_users_count',
        'product_show_click_users_ratio',
        'product_click_pay_users_ratio',
        'product_gpm_amount_yuan'
    ];

    assert.match(html, /key: 'product_pay_amount_yuan',[\s\S]*direction: 'desc'/);
    assert.match(html, /aria-sort="\$\{ariaSort\}"/);
    assert.match(html, /class="product-sort-button \$\{isActive \? 'is-active' : ''\}"/);
    for (const key of sortKeys) {
        assert.match(html, new RegExp(`renderProductSortHeader\\(room\\.roomId, '${key}'`));
    }
});

function loadQianchuanRuntime(html = fs.readFileSync(rendererPath, 'utf8')) {
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .find((match) => match[1].includes('function qianchuanRows('));
    const context = vm.createContext({ window: { addEventListener() {} } });
    vm.runInContext(script[1], context);
    return context;
}

test('Qianchuan tabs show full product results, plan rows, and separate material associations', () => {
    const html = fs.readFileSync(rendererPath, 'utf8');
    const context = loadQianchuanRuntime(html);
    assert.match(html, /role="tab"[^>]+aria-controls="qianchuanPanel"/);
    const products = { shop: '测试店', kind: 'products', data: {
        products: [{ id: '001' }], allProducts: [{ id: '001' }, { id: '002' }], planRows: [{ id: '003' }]
    } };
    const material = { id: '004', associatedProducts: [{ id: '005' }] };
    const associations = { shop: '测试店', kind: 'associations', data: { items: [material] } };
    const fullRows = context.qianchuanRows('products', [products, associations]);
    assert.deepEqual(Array.from(fullRows, (row) => [row.item.id, row.top]), [['001', true], ['002', false]]);
    assert.equal(context.qianchuanRows('plans', [products])[0].item.id, '003');
    assert.equal(context.qianchuanRows('associations', [products, associations])[0].material, material);
    assert.equal(context.qianchuanSpend({
        statCostForRoi2: { value: 123.45, valueStr: '123.45' },
        statCostForOverallRoi2: { value: 234.56, valueStr: '234.56' }
    }), '123.45');
});

test('Qianchuan renders raw material rows in archive order with duplicate and missing IDs', () => {
    const runtime = loadQianchuanRuntime();
    const row = (id, name, spend) => ({
        Dimensions: { material_id: { Value: id }, material_name_v2: { Value: name } },
        Metrics: { stat_cost_for_roi2: { Value: spend } }
    });
    const rows = [row('001', '第一条', 7), row(undefined, '缺少 ID', 5), row('001', '重复 ID', 3)];
    const records = [{ shop: '测试店', kind: 'materials', data: { rows } }];
    const displayed = runtime.qianchuanRows('materials', records);
    assert.deepEqual(Array.from(displayed, ({ item }) => [item.id, item.name, runtime.qianchuanSpend(item.metrics)]), [
        ['001', '第一条', 7], [undefined, '缺少 ID', 5], ['001', '重复 ID', 3]
    ]);
});

test('Qianchuan keeps daily trends separate from overlapping archives and matches the current shop and record', () => {
    const runtime = loadQianchuanRuntime();
    const day = '2026-01-01';
    const shop = '测试店';
    const id = '7707204313541558315';
    const olderShop = { shop: '其他店', kind: 'materials', collectedAt: '2026-01-01T21:00:00Z', data: {
        dailyMetrics: [{ date: day, items: [{ id, metrics: { stat_cost_for_roi2: 999 } }] }]
    } };
    const aggregate = { shop, kind: 'materials', date: day, collectedAt: '2026-01-01T12:00:00Z', data: {
        startDate: '2025-12-30', endDate: day,
        rows: [{ Dimensions: { material_id: { Value: id } }, Metrics: { stat_cost_for_roi2: { Value: 250 } } }],
        dailyMetrics: [{ date: '2025-12-31', items: [{ id, metrics: {
            stat_cost_for_roi2: { ValueStr: '1,025.20' }, total_pay_order_gmv_for_roi2: { Value: 3500 },
            total_pay_order_gmv_include_coupon_for_roi2: { Value: 4800 },
            product_click_count_for_roi2: { Value: 0 }, product_show_count_for_roi2: { Value: 200 }
        } }] }]
    } };
    const exact = { shop, kind: 'materials', date: '2025-12-31', collectedAt: '2025-12-31T23:30:00Z', data: {
        startDate: '2025-12-31', endDate: '2025-12-31',
        rows: [{ Dimensions: { material_id: { Value: id } }, Metrics: { stat_cost_for_roi2: { Value: 1000 } } }]
    } };
    const result = runtime.qianchuanTrendData([olderShop, aggregate, exact], { date: day, shop, kind: 'materials', ids: [id] });
    assert.deepEqual(JSON.parse(JSON.stringify(result)), [
        { date: '2025-12-30', spend: null, amount: null, ctr: null },
        { date: '2025-12-31', spend: 1025.2, amount: 3500, ctr: 0 },
        { date: day, spend: null, amount: null, ctr: null }
    ]);
});

test('Qianchuan daily linked-plan trends weight click rates by impressions and keep incomplete totals empty', () => {
    const runtime = loadQianchuanRuntime();
    const date = '2026-12-07';
    const previous = '2026-12-06';
    const shop = '测试店';
    const data = { dailyMetrics: [
        { date: previous, items: [
            { id: '1', metrics: { statCostForRoi2: 500, totalPayOrderGmvForRoi2: 1200, productClickRateForRoi2: { valueStr: '3.25%' } } },
            { id: '2', metrics: { statCostForRoi2: 500, productClickRateForRoi2: { valueStr: '5.10%' } } }
        ] },
        { date, items: [
            { id: '1', metrics: { statCostForRoi2: { value: 0 }, totalPayOrderGmvForRoi2: { value: 2500 }, productClickCountForRoi2: 5, productShowCountForRoi2: 100 } },
            { id: '2', metrics: { statCostForRoi2: { value: 700 }, totalPayOrderGmvForRoi2: { value: 1700 }, productClickCountForRoi2: 25, productShowCountForRoi2: 900 } }
        ] }
    ] };
    const records = [{ shop, kind: 'products', date, data, collectedAt: '2026-12-07T12:00:00Z' }];
    const trend = (ids) => JSON.parse(JSON.stringify(runtime.qianchuanTrendData(records, { date, shop, kind: 'products', ids })));
    assert.deepEqual(trend(['1', '2', '2']).slice(1), [
        { date: previous, spend: 1000, amount: null, ctr: null },
        { date, spend: 700, amount: 4200, ctr: 3 }
    ]);
    assert.deepEqual(trend(['1'])[1], { date: previous, spend: 500, amount: 1200, ctr: 3.25 });
    assert.deepEqual(trend(['1', 'missing'])[2], { date, spend: null, amount: null, ctr: null });
});

test('Qianchuan orders spend descending by default and keeps zero and missing values distinct', () => {
    const runtime = loadQianchuanRuntime();
    const row = (id, metrics) => ({ item: { id, metrics } });
    const rows = [
        row('missing', {}), row('low', { statCostForRoi2: 12 }),
        row('zero', { stat_cost_for_roi2: { ValueStr: '0.00' } }),
        row('high', { statCostForRoi2: { valueStr: '1,200.00' } }),
        row('tie', { statCostForRoi2: { value: 1200 } }), row('blank', { statCostForRoi2: { valueStr: '' } })
    ];
    const ids = (data) => Array.from(data, ({ item }) => item.id);
    assert.deepEqual(ids(runtime.sortQianchuanRowsBySpend(rows)), ['high', 'tie', 'low', 'zero', 'missing', 'blank']);
    assert.deepEqual(ids(runtime.sortQianchuanRowsBySpend(rows, 'asc')), ['zero', 'low', 'high', 'tie', 'missing', 'blank']);
    assert.deepEqual(ids(rows), ['missing', 'low', 'zero', 'high', 'tie', 'blank']);
});
