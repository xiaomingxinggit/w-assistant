const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rendererPath = path.resolve(__dirname, '../src/presentation/renderer/index.html');

function loadRendererRuntime(elements = {}) {
    const html = fs.readFileSync(rendererPath, 'utf8');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const tableBody = { addEventListener() {} };
    const context = {
        document: {
            documentElement: { setAttribute() {} },
            getElementById(id) {
                return id === 'tableBody' ? tableBody : elements[id] ?? null;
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

function loadLiveTable(...roomIds) {
    const elements = { emptyView: { style: {} }, tableCard: { style: {} }, activeCountLabel: {}, toggleAllBtn: {} };
    for (const id of roomIds) {
        elements['row-' + id] = { classList: { add() {}, remove() {} } };
        elements['card-' + id] = { classList: { add() {}, remove() {} }, innerHTML: '' };
    }
    const runtime = loadRendererRuntime(elements);
    return { runtime, table: runtime.document.getElementById('tableBody'), elements };
}

test('collapsed rooms skip product data and render the latest snapshot immediately on expansion', () => {
    const { runtime, table, elements } = loadLiveTable('a');
    let reads = 0;
    runtime.updateTable([{
        roomId: 'a',
        get productList() {
            reads++;
            return { products: [{ productName: '旧商品' }] };
        }
    }]);
    assert.equal(reads, 0);
    runtime.updateTable([{ roomId: 'a', productList: { products: [
        { productName: '新商品', product_pay_amount_yuan: 1234.5, product_show_users_count: 12345, product_click_users_count: 0 }
    ] } }]);
    assert.doesNotMatch(table.innerHTML, /product-subtable|新商品/);

    runtime.toggleRoom('a');
    const card = elements['card-a'];
    assert.match(card.innerHTML, /新商品[\s\S]*¥1,234\.50[\s\S]*>12,345<[\s\S]*>0</);
    assert.doesNotMatch(card.innerHTML, /旧商品/);
    runtime.toggleRoom('a');
    assert.doesNotMatch(card.innerHTML, /product-subtable/);
});

test('expand all restores each room’s sort order, fallback product and empty state', () => {
    const { runtime, table, elements } = loadLiveTable('a', 'b', 'c');
    const rooms = [
        { roomId: 'a', productList: { products: [
            { productName: '高价', product_pay_amount_yuan: 20 },
            { productName: '低价', product_pay_amount_yuan: 10 }
        ] } },
        { roomId: 'b', explainingProduct: { productName: '正在讲解', recentFiveMinClickCount: 2345 } },
        { roomId: 'c' }
    ];
    runtime.updateTable(rooms);
    runtime.toggleRoom('a');
    runtime.setProductSort('a', 'product_pay_amount_yuan');
    runtime.toggleRoom('a');
    runtime.updateTable(rooms);
    assert.doesNotMatch(table.innerHTML, /product-subtable/);
    runtime.toggleAllRooms();
    assert.match(elements['card-a'].innerHTML, /低价[\s\S]*高价/);
    assert.match(elements['card-b'].innerHTML, /正在讲解[\s\S]*>2,345</);
    assert.match(elements['card-c'].innerHTML, /暂无商品数据/);

    runtime.updateTable([{ roomId: 'a', explainingProduct: { productName: '更新后' } }]);
    assert.match(table.innerHTML, /更新后/);
    runtime.toggleAllRooms();
    assert.doesNotMatch(elements['card-a'].innerHTML, /product-subtable/);
});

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

test('system settings keep a stable height across categories and scroll long forms within the viewport', () => {
    const css = fs.readFileSync(path.join(path.dirname(rendererPath), 'settings.css'), 'utf8');
    const dialog = css.match(/#settingsDialog\s*\{([^}]*)\}/)?.[1] ?? '';

    assert.match(dialog, /^\s*(?:height|block-size):\s*(?:\d|calc\(|min\(|clamp\()/m);
    assert.match(css, /\.app-settings\s*\{[^}]*max-height:\s*[^;]*dvh/);
    assert.match(css, /\.settings-content\s*\{[^}]*overflow(?:-y)?:\s*auto/);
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

test('Qianchuan overview shows material metrics alongside the linked plans’ daily spend and sales', () => {
    const runtime = loadQianchuanRuntime();
    const date = '2026-12-08';
    const shop = '测试店';
    const metrics = (spend, amount, clicks) => ({
        stat_cost_for_roi2: spend, total_pay_order_gmv_for_roi2: amount,
        product_click_count_for_roi2: clicks, product_show_count_for_roi2: 100
    });
    const record = (kind, dailyMetrics) => ({ shop, kind, data: { dailyMetrics } });
    const records = [
        record('materials', [
            { date: '2026-12-06', items: [{ id: 'material', metrics: metrics(10, 20, 0) }] },
            { date: '2026-12-07', items: [{ id: 'other', metrics: metrics(15, 30, 12) }] },
            { date, items: [{ id: 'material', metrics: metrics(20, 50, 3) }] }
        ]),
        record('products', [
            { date: '2026-12-07', items: [{ id: 'first', metrics: metrics(30, 70, 9) }, { id: 'second', metrics: metrics(20, 40, 7) }] },
            { date, items: [{ id: 'first', metrics: metrics(35, 75, 8) }, { id: 'second', metrics: metrics(25, 60, 6) }] }
        ])
    ];
    const result = runtime.qianchuanDetailTrendData(records,
        { date, shop, kind: 'products', ids: ['first', 'second'] },
        { date, shop, kind: 'materials', ids: ['material'] });
    assert.deepEqual(JSON.parse(JSON.stringify(result)), [
        { date: '2026-12-06', spend: 10, amount: 20, ctr: 0, planSpend: null, planAmount: null },
        { date: '2026-12-07', spend: null, amount: null, ctr: null, planSpend: 50, planAmount: 110 },
        { date, spend: 20, amount: 50, ctr: 3, planSpend: 60, planAmount: 135 }
    ]);
});

test('地域按单日分类对齐，区间汇总、其他指标、素材和店铺不会混入三天对比', () => {
    const runtime = loadQianchuanRuntime();
    const dates = ['2026-12-12', '2026-12-13', '2026-12-14'];
    const shop = '测试店';
    const id = '7707204313541558315';
    const metric = 'product_show_count_for_audience';
    const dimension = 'city_name';
    const city = (key, label, value) => ({ key, label, value });
    const report = (total, rows) => ({ dimension, metric, total: { value: total }, rows });
    const other = { id, reports: [report(200, [city('1', '其他市', 200)])] };
    const record = { date: '2026-12-15', shop, kind: 'materials', data: {
        startDate: dates[0], endDate: dates[2], audience: [other],
        dailyAudience: [
            { date: dates[0], items: [{ id, reports: [report(100, [city('1', '某市', 30), city(0, '未知', 0)])] }] },
            { date: dates[1], items: [{ ...other, id: '7707204313541558316' }, { id, reports: [
                { ...other.reports[0], metric: 'product_click_count_for_audience' }
            ] }] },
            { date: dates[2], items: [{ id, reports: [report(200, [city('2', '乙市', 10), city('1', '某市', 100)])] }] }
        ]
    } };
    const records = [
        { ...record, shop: '其他店', data: { startDate: dates[1], endDate: dates[1], audience: [other] } },
        { ...record, kind: 'products', data: { startDate: dates[1], endDate: dates[1], audience: [other] } },
        record
    ];
    const data = JSON.parse(JSON.stringify(runtime.qianchuanAudienceTrendData(records, { dates, shop, materialId: id, metric, dimension })));
    assert.deepEqual(data.groups, [
        { name: '某市', days: [{ value: 30, share: 30 }, null, { value: 100, share: 50 }], changePoints: 20 },
        { name: '乙市', days: [null, null, { value: 10, share: 5 }], changePoints: null },
        { name: '未知', days: [{ value: 0, share: 0 }, null, null], changePoints: null }
    ]);
    assert.equal(data.days[1].available, false);
});

test('年龄分布按年龄下限排序，将18岁以下放在18-23之前', () => {
    const runtime = loadQianchuanRuntime();
    const date = '2026-12-14';
    const metric = 'product_show_count_for_audience';
    const report = { dimension: 'age', metric, rows: [
        { key: '18-23', label: '18-23', value: 30 }, { key: '-18', label: '18岁以下', value: 20 },
        { key: '50-', label: '50岁以上', value: 10 }, { key: '31-40', label: '31-40', value: 40 }
    ] };
    const record = { date, shop: '测试店', kind: 'materials', data: {
        startDate: date, endDate: date, audience: [{ id: '1', reports: [report] }]
    } };
    const data = runtime.qianchuanAudienceTrendData([record], {
        dates: [date], shop: record.shop, materialId: '1', metric, dimension: 'age'
    });
    assert.deepEqual(Array.from(data.groups, g => g.name), ['18岁以下', '18-23', '31-40', '50岁以上']);
});

test('逐日分布区分未归档、空报告、残缺报告和真实零值，金额按分校验', () => {
    const runtime = loadQianchuanRuntime();
    const date = '2026-12-08';
    const shop = '测试店';
    const metric = 'total_pay_order_gmv_include_coupon_for_roi2';
    const reports = [
        { dimension: 'age', metric, rows: [], totalCount: 0 },
        { dimension: 'gender', metric, rows: [{ label: '女', value: 0 }], total: { value: 0 } },
        { dimension: 'city_name', metric, rows: [{ label: '某市', value: 1 }], totalCount: 2 },
        { dimension: 'province_name', metric, rows: [{ label: '某省', value: null }] }
    ];
    const records = [{ date, shop, kind: 'materials', data: { startDate: date, endDate: date, audience: [{ id: '1', reports }] } }];
    const trend = dimension => runtime.qianchuanAudienceTrendData(records, { dates: [date], shop, materialId: '1', metric, dimension });
    assert.equal(trend('user_group_label_name').days[0].available, false);
    assert.equal(trend('age').days[0].available, true);
    assert.equal(trend('age').groups.length, 0);
    assert.equal(trend('gender').groups[0].days[0].value, 0);
    assert.equal(trend('gender').groups[0].days[0].share, null);
    assert.equal(trend('city_name').days[0].available, false);
    assert.equal(trend('province_name').days[0].available, false);
    reports[2] = { dimension: 'city_name', metric, total: { value: 1500 },
        rows: [{ label: '郑州', value: 1437 }, { label: '合肥', value: 1437 }] };
    reports[1] = { dimension: 'gender', metric, total: { value: 0.3 },
        rows: [{ label: '女', value: 0.2 }, { label: '男', value: 0.1 }] };
    assert.equal(trend('city_name').days[0].available, false);
    assert.equal(trend('gender').days[0].total, 0.3);
});

test('Qianchuan audience trends select the newest valid report for each day, shop, material and metric', () => {
    const runtime = loadQianchuanRuntime();
    const dates = ['2026-12-06', '2026-12-07', '2026-12-08'];
    const shop = '测试店';
    const id = '7707204313541558315';
    const metric = 'product_show_count_for_audience';
    const report = (value, total, extra = {}) => ({
        dimension: 'user_group_label_name', metric,
        rows: [
            { key: 'genz', value },
            { key: 'town', label: '小镇青年', value: 0 }
        ],
        total: { value: total }, totalCount: 2,
        ...extra
    });
    const snapshot = (time, audience, extra = {}, owner = shop) => ({
        shop: owner, kind: 'materials', collectedAt: '2026-12-08T' + time + ':00Z',
        data: { audience: [{ id, reports: audience }], ...extra }
    });
    const records = [
        snapshot('20:00', [report(1990, 2000)], { startDate: dates[0], endDate: dates[2] }),
        snapshot('19:00', [report(1500, 2000)], { startDate: dates[0], endDate: dates[0] }, '其他店'),
        snapshot('18:00', [report(1800, 2000)], { startDate: dates[0], endDate: dates[0],
            audience: [{ id: '其他素材', reports: [report(1800, 2000)] }] }),
        snapshot('17:00', [report(800, 1000, { metric: 'product_click_count_for_audience' })],
            { startDate: dates[0], endDate: dates[0] }),
        snapshot('16:00', [], { startDate: dates[0], endDate: dates[2], dailyAudience: [
            { date: dates[0], items: [{ id, reports: [report(500, 2000)] }] },
            { date: dates[1], items: [{ id, reports: [report(990, 1000, { totalCount: 3 })] }] }
        ] }),
        snapshot('15:00', [report(100, 2000)], { startDate: dates[0], endDate: dates[0] }),
        snapshot('14:00', [report(750, 1000)], { startDate: dates[2], endDate: dates[2] })
    ];
    const { days, groups } = JSON.parse(JSON.stringify(
        runtime.qianchuanAudienceTrendData(records, { dates, shop, materialId: id, metric })
    ));
    assert.equal(groups.length, 8);
    assert.deepEqual(days, [
        { date: dates[0], available: true, total: 2000, hasDistribution: true },
        { date: dates[1], available: false, total: null, hasDistribution: false },
        { date: dates[2], available: true, total: 1000, hasDistribution: true }
    ]);
    assert.deepEqual(groups[0], {
        name: 'Z世代', days: [{ value: 500, share: 25 }, null, { value: 750, share: 75 }], changePoints: 50
    });
    assert.deepEqual(groups[1], {
        name: '小镇青年', days: [{ value: 0, share: 0 }, null, { value: 0, share: 0 }], changePoints: 0
    });
    assert.deepEqual(groups[2].days, [null, null, null]);
});

test('Qianchuan audience trends distinguish an empty report from a reported zero value', () => {
    const runtime = loadQianchuanRuntime();
    const dates = ['2026-12-06', '2026-12-07', '2026-12-08'];
    const shop = '测试店';
    const metric = 'total_pay_order_gmv_include_coupon_for_roi2';
    const id = '素材';
    const records = [{ shop, kind: 'materials', data: { dailyAudience: [
        { date: dates[0], items: [{ id, reports: [
            { dimension: 'user_group_label_name', metric, totalCount: 1, total: { value: 0 },
                rows: [{ key: 'genz', label: 'Z世代', value: 0 }] }
        ] }] },
        { date: dates[1], items: [{ id, reports: [
            { dimension: 'user_group_label_name', metric, totalCount: 0, total: { value: 0 }, rows: [] }
        ] }] },
        { date: dates[2], items: [{ id, reports: [
            { dimension: 'user_group_label_name', metric, totalCount: 2, total: null,
                rows: [{ key: 'genz', label: 'Z世代', value: 50.25 }, { label: '都市银发', value: 50.25 }] }
        ] }] }
    ] } }];
    const { days, groups } = JSON.parse(JSON.stringify(
        runtime.qianchuanAudienceTrendData(records, { dates, shop, materialId: id, metric })
    ));
    assert.deepEqual(days, [
        { date: dates[0], available: true, total: 0, hasDistribution: true },
        { date: dates[1], available: true, total: 0, hasDistribution: false },
        { date: dates[2], available: true, total: 100.5, hasDistribution: true }
    ]);
    assert.deepEqual(groups[0], {
        name: 'Z世代', days: [{ value: 0, share: null }, null, { value: 50.25, share: 50 }], changePoints: null
    });
});

test('Qianchuan keeps consecutive audience dates on the selected shop anchor independently of performance', () => {
    const runtime = loadQianchuanRuntime();
    const date = '2026-12-08';
    const shop = '测试店';
    const id = '素材';
    const metric = 'product_show_count_for_audience';
    const groupReport = (value) => ({
        dimension: 'user_group_label_name', metric, rows: [{ key: 'genz', value }], total: { value }, totalCount: 1
    });
    const daily = (date, value) => ({ date, items: [{ id, reports: [groupReport(value)] }] });
    const records = [
        { date, shop: '其他店', kind: 'materials', data: { audienceTrendEndDate: '2026-12-07' } },
        { date, shop, kind: 'materials', data: {
            audienceTrendEndDate: '2026-12-04',
            dailyAudience: [daily('2026-12-02', 20), daily('2026-12-04', 40)],
            dailyMetrics: [{ date, items: [{ id, metrics: { stat_cost_for_roi2: 800 } }] }]
        } },
        { date: '2026-12-06', shop, kind: 'materials', data: { dailyAudience: [daily('2026-12-06', 60)] } }
    ];
    const selection = { date, shop, kind: 'materials', ids: [id] };
    const window = JSON.parse(JSON.stringify(runtime.qianchuanAudienceWindow(records, selection)));
    assert.deepEqual(window, { confirmed: true, dates: ['2026-12-02', '2026-12-03', '2026-12-04'] });
    const trend = runtime.qianchuanAudienceTrendData(records, { dates: window.dates, shop, materialId: id, metric });
    assert.deepEqual(Array.from(trend.days, ({ date, available }) => [date, available]), [
        ['2026-12-02', true], ['2026-12-03', false], ['2026-12-04', true]
    ]);
    const performance = runtime.qianchuanTrendData(records, selection);
    assert.deepEqual(Array.from(performance, ({ date }) => date), ['2026-12-06', '2026-12-07', '2026-12-08']);
    assert.equal(performance.at(-1).spend, 800);
});

test('Qianchuan infers a legacy audience window from usable single-day shop reports', () => {
    const runtime = loadQianchuanRuntime();
    const date = '2026-12-08';
    const shop = '测试店';
    const metric = 'product_show_count_for_audience';
    const snapshot = (date, data, store = shop) => ({ date, shop: store, kind: 'materials', data });
    const item = (rows) => ({ id: '同店另一条素材', reports: [
        { dimension: 'user_group_label_name', metric, rows, totalCount: rows.length }
    ] });
    const daily = (date, rows) => ({ date, items: [item(rows)] });
    const valid = [{ key: 'genz', value: 25 }];
    const noUsableDays = [
        snapshot(date, { audienceTrendEndDate: date, dailyAudience: [
            daily(date, valid), daily('2026-12-07', []),
            daily('2026-12-06', [{ label: '其他人群', value: 25 }]), daily('2026-12-05', [{ key: 'genz', value: 0 }])
        ] }),
        snapshot('2026-12-07', { startDate: '2026-12-05', endDate: '2026-12-07', audience: [item(valid)] }),
        snapshot('2026-12-09', { dailyAudience: [daily('2026-12-07', valid)] }),
        snapshot(date, { dailyAudience: [daily('2026-12-07', valid)] }, '其他店')
    ];
    const exact = snapshot('2026-12-04', { startDate: '2026-12-04', endDate: '2026-12-04', audience: [item(valid)] });
    const window = (records) => JSON.parse(JSON.stringify(runtime.qianchuanAudienceWindow(records, { date, shop })));
    assert.deepEqual(window(noUsableDays), { confirmed: false, dates: [] });
    const cityOnly = snapshot(date, { startDate: '2026-12-06', endDate: '2026-12-06', audience: [{
        id: '1', reports: [{ dimension: 'city_name', metric, rows: [{ label: '某\u00b7市', value: 3 }] }]
    }] });
    const { dates } = window([cityOnly]);
    assert.equal(dates.at(-1), '2026-12-06');
    assert.equal(runtime.qianchuanAudienceTrendData([cityOnly], {
        dates, shop, materialId: '1', metric, dimension: 'city_name'
    }).groups[0].name, '某 市');
    assert.deepEqual(window([...noUsableDays, exact]), {
        confirmed: false, dates: ['2026-12-02', '2026-12-03', '2026-12-04']
    });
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
