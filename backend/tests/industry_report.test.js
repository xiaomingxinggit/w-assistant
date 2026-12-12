const test = require('node:test');
const assert = require('node:assert/strict');
const { ReportError } = require('../src/collector/qianchuan-browser/network');
const { rankTarget, observedTarget, decodeRankPage, parseRanking, rankingCsv, productBoards } = require('../src/collector/industry/report');

const product = { kind: 'product', board: '商品卡榜', period: '实时' };
const category = '鞋靴箱包 / 鞋靴 / 女鞋';
const safeError = error => error instanceof ReportError && !error.message.includes('PRIVATE');

test('榜单按北京时间零点切换，实时取当天，其余周期截止昨天且包含首尾', () => {
    const midnight = Date.parse('2024-02-29T16:00:00Z');
    assert.deepEqual(rankTarget(product, midnight - 1), {
        ...product, category, from: '2024-02-29', to: '2024-02-29', dateType: '1'
    });
    assert.deepEqual(rankTarget(product, midnight), {
        ...product, category, from: '2024-03-01', to: '2024-03-01', dateType: '1'
    });
    for (const kind of ['product', 'merchant']) {
        for (const [period, from, dateType] of [
            ['近1天', '2024-02-29', '20'], ['近7天', '2024-02-23', '21'], ['近30天', '2024-01-31', '23']
        ]) {
            assert.deepEqual(rankTarget({ kind, period }, midnight), {
                kind, ...(kind === 'product' ? { board: '商品卡榜' } : { carrier: '不限' }),
                period, category, from, to: '2024-02-29', dateType
            });
        }
    }
});

test('只接受榜单和匹配的预设周期，错误不回显输入', () => {
    for (const input of [
        null, [], {}, { kind: 'merchant', period: '实时' }, { ...product, period: '近3天' },
        { ...product, shop: 'PRIVATE' }, { ...product, from: '2024-02-29' }, { ...product, category },
        { ...product, kind: 'PRIVATE' }, { ...product, period: ['实时'] }, { ...product, period: 'constructor' }
    ]) assert.throws(() => rankTarget(input), safeError);
});

const report = {
    ...product, category, shop: 'chikoku鞋类旗舰店',
    from: '2024-02-29', to: '2024-02-29', fetchedAt: '2024-03-01T00:00:00.000Z',
    columns: ['商品名称', '商品ID'],
    rows: [{ label: '1', values: ['春款 女鞋', '101'] }, { label: '2', values: ['夏款', '102'] }]
};

test('商品子榜只接受罗盘九个标签，旧请求和旧批次均按商品卡榜读取', () => {
    const boards = ['总榜', '搜索榜', '直播榜', '商品卡榜', '达人带货榜', '短视频榜', '实时爆品挖掘榜', '退后购买榜', '同行低退榜'];
    assert.deepEqual(productBoards, boards);
    for (const board of boards) {
        assert.equal(rankTarget({ ...product, board }).board, board);
        assert.equal(parseRanking({ ...report, board }).board, board);
    }
    const { board, ...old } = report;
    assert.equal(parseRanking(old).board, '商品卡榜');
    for (const board of ['PRIVATE', '', null, ['直播榜'], 'constructor', '__proto__']) {
        assert.throws(() => rankTarget({ ...product, board }), safeError);
        assert.throws(() => parseRanking({ ...report, board }), safeError);
    }
    assert.throws(() => rankTarget({ ...product, board: '实时爆品挖掘榜', period: '近7天' }), safeError);
    assert.throws(() => rankTarget({ kind: 'merchant', board: '总榜', period: '近7天' }), safeError);
    assert.throws(() => rankTarget({ kind: 'product', period: '近7天', extra: true }), safeError);
});

test('商家新任务及罗盘实际日期固定经营载体不限，历史兼容商品卡，商品榜不接受经营载体', () => {
    const merchant = { kind: 'merchant', period: '近1天' };
    const { board, ...shared } = report;
    const archived = { ...shared, ...merchant, columns: ['店铺名称', '店铺ID'] };
    const target = rankTarget({ ...merchant, carrier: '不限' });
    assert.equal(target.carrier, '不限');
    const actual = observedTarget(target, '21', '2024/02/29 00:00:00');
    assert.equal(actual.period, '近7天');
    assert.equal(actual.carrier, '不限');
    assert.throws(() => rankTarget({ ...merchant, carrier: '商品卡' }), safeError);
    for (const carrier of ['不限', '商品卡']) {
        assert.equal(parseRanking({ ...archived, carrier }).carrier, carrier);
        assert.throws(() => rankTarget({ ...product, carrier }), safeError);
        assert.throws(() => parseRanking({ ...report, carrier }), safeError);
    }
    for (const carrier of ['PRIVATE', '', null, ['商品卡'], '0', 3, 'constructor']) {
        assert.throws(() => rankTarget({ ...merchant, carrier }), safeError);
        assert.throws(() => parseRanking({ ...archived, carrier }), safeError);
    }
});

test('历史榜单只返回预览字段，按原统计区间校验，清理旧分隔符', () => {
    const parsed = parseRanking({
        ...report, url: 'PRIVATE', token: 'PRIVATE', dateType: '1',
        rows: [{ ...report.rows[0], raw: 'PRIVATE', values: ['春款\u00b7女鞋', '101'] }, report.rows[1]]
    });
    assert.deepEqual(parsed, { ...report, rowCount: 2 });
    const rows = Array.from({ length: 200 }, (_, i) => ({ label: String(i + 1), values: ['店', String(i)] }));
    const { board, ...shared } = report;
    const full = {
        ...shared, kind: 'merchant', period: '近7天', from: '2024-02-23', shop: 'chikoku女鞋旗舰店',
        columns: ['店铺名称', '店铺ID'], rows, rowCount: 200
    };
    assert.deepEqual(parseRanking(full), { ...full, carrier: '商品卡' });
    assert.throws(() => parseRanking({ ...full, rowCount: 201, rows: [...rows, { label: '201', values: ['店', '200'] }] }), safeError);
});

test('归档拒绝未授权店铺、无效日期、列冲突、重复 ID、缺失名次及错误字段', () => {
    for (const invalid of [
        { shop: 'PRIVATE' }, { shop: '__proto__' }, { shop: ['chikoku官方旗舰店'] }, { category: 'PRIVATE' },
        { period: '近7天' }, { kind: 'merchant' }, { from: '2024-02-30', to: '2024-02-30' },
        { fetchedAt: '2024-02-30T00:00:00.000Z' }, { fetchedAt: 'PRIVATE' }, { rowCount: 1 }, { rows: [] },
        { columns: ['序号', ' 序号'] }, { columns: ['排名', 'ID'] }, { columns: ['ID', '名次'] },
        { columns: [' ', 'ID'] }, { columns: ['名称'] }, { rows: [report.rows[1]] },
        { rows: [report.rows[0], { label: '2', values: ['夏款', '101'] }] },
        { rows: [{ label: '1', values: [{ token: 'PRIVATE' }, '1'] }] },
        { rows: [{ label: '1', values: ['https://PRIVATE', '1'] }] }
    ]) assert.throws(() => parseRanking({ ...report, ...invalid }), safeError);
});

test('CSV 保留长编号、引号与换行，表头及单元格避免触发公式', () => {
    const csv = rankingCsv({
        columns: ['商品\u00b7名称', '商品ID', '=1', '变动'],
        rows: [
            { label: '1', values: ['女鞋,"春款"\n新款', '9182345678901234567', '  =1+1', '+1'] },
            { label: '2', values: ['@A', '10', '＠A', '-1'] },
            { label: '3', values: ['\t鞋', '0', '＋1', ''] }
        ]
    });
    assert.equal(csv, '\uFEFF排名,商品 名称,商品ID,\'=1,变动\r\n' +
        '1,"女鞋,""春款""\n新款",\'9182345678901234567,\'  =1+1,\'+1\r\n' +
        "2,'@A,10,'＠A,'-1\r\n3,'\t鞋,0,'＋1,\r\n");
});

function productPage() {
    return { st: 0, data: {
        page_result: { page_no: 1, page_size: 10, total: 1 },
        data_head: [
            { index_name: 'pay_amt', index_display: '支付金额' },
            { index_name: 'pay_rate', index_display: '支付率' },
            { index_name: 'click', index_display: '点击次数' },
            { index_name: 'pay_cnt', index_display: '成交订单数' }
        ],
        card_list: [{
            rank: 1, promote: { unit: 'number', value: 3 },
            product_info: { id: '9182345678901234567', name: ' 春款\u00b7女鞋 ', price_bin: '¥50-¥100', qr_code: 'PRIVATE' },
            shop_info: { shop_id: '001', shop_name: '鞋店', url: 'https://PRIVATE' },
            pay_cnt: { value_range: [{ unit: 'number', value: 0 }, { unit: 'number', value: 50 }] },
            pay_amt: { value_range: [{ unit: 'price', value: 1250 }, { unit: 'price', value: 50000 }] },
            pay_rate: { value_range: [{ unit: 'ratio', value: 0.07 }, { unit: 'ratio', value: 0.0825 }] }
        }]
    } };
}

test('商品榜按动态表头转换金额、比例和区间，区分零和缺失，丢弃链接与额外字段', () => {
    const body = productPage();
    assert.deepEqual(decodeRankPage('product', body, 1, 10), {
        total: 1,
        columns: ['商品名称', '商品ID', '店铺名称', '店铺ID', '价格带', '排名变化', '支付金额', '支付率', '点击次数', '成交订单数'],
        rows: [{ label: '1', values: [
            '春款 女鞋', '9182345678901234567', '鞋店', '001', '¥50-¥100', '+3', '¥12.5-¥500', '7%-8.25%', '', '0-50'
        ] }]
    });
    body.data.card_list[0].newly_on_ranking = true;
    assert.equal(decodeRankPage('product', body, 1, 10).rows[0].values[5], '新上榜');
});

test('商品榜第 20 页校验 191 至 200 名及商品 ID，允许同一店铺多件商品', () => {
    const body = productPage();
    const data = body.data;
    data.page_result = { page_no: 20, page_size: 10, total: 200 };
    data.card_list = Array.from({ length: 10 }, (_, i) => ({
        rank: 191 + i, product_info: { id: String(i), name: '女鞋' }, shop_info: { shop_id: '001', shop_name: '鞋店' }
    }));
    const { rows } = decodeRankPage('product', body, 20, 10);
    assert.equal(rows.at(-1).label, '200');
    assert.deepEqual(rows.at(-1).values.slice(0, 6), ['女鞋', '9', '鞋店', '001', '', '']);
    data.card_list[9].product_info.id = '0';
    assert.throws(() => decodeRankPage('product', body, 20, 10), /重复/);
});

function detailPage(live = false) {
    const range = (unit, low, high) => ({ value_range: [{ unit, value: low }, { unit, value: high }] });
    const item = {
        product_info: {
            name: ' 新款女鞋 ', id: '9182345678901234567', rank: 11, price_bin: '¥68-¥109',
            newly_on_ranking: true, image_url: 'https://PRIVATE',
            shop_list: [{ shop_id: '001', shop_name: '一店', author_info: 'PRIVATE' }, { shop_id: '002', shop_name: '二店' }]
        },
        product_click_cnt: range('number', 50, 100),
        pay_combo_cnt: range('number', 0, 5)
    };
    if (live) {
        item.pay_amt = { extra_value: { unauthorized: { unit: 'number', value: 1 } } };
        item.live_room_cnt = range('number', 10, 15);
        item.author_list = [{ nickname: '主播甲', image: 'PRIVATE' }, { nickname: '主播乙', aweme_id: 'PRIVATE' }];
    } else {
        item.new_pay_amt = range('price', 1000, 2500);
        item.product_click_pay_cnt_ratio = range('ratio', 0.01, 0.05);
    }
    return { st: 0, data: { page_result: { page_no: 2, page_size: 10, total: 11 }, data_result: [item] } };
}

test('总榜读取商品内嵌名次、店铺列表、成交金额、件数和点击转化率', () => {
    const page = detailPage();
    assert.deepEqual(decodeRankPage('product', page, 2, 10, '总榜'), {
        total: 11,
        columns: ['商品名称', '商品ID', '店铺名称', '店铺ID', '价格带', '排名变化',
            '用户支付金额', '点击次数', '点击成交转化率', '成交件数'],
        rows: [{ label: '11', values: [
            '新款女鞋', '9182345678901234567', '一店、二店', '001、002', '¥68-¥109', '新上榜',
            '¥10-¥25', '50-100', '1%-5%', '0-5'
        ] }]
    });
    const item = page.data.data_result[0];
    item.product_info.newly_on_ranking = false;
    delete item.product_click_pay_cnt_ratio;
    const { rows } = decodeRankPage('product', page, 2, 10, '总榜');
    assert.equal(rows[0].values[5], '');
    assert.equal(rows[0].values[8], '');
});

test('直播榜保留直播间数和达人昵称，权限遮挡的数值留空，剔除图片和账号', () => {
    const page = detailPage(true);
    const { columns, rows } = decodeRankPage('product', page, 2, 10, '直播榜');
    assert.deepEqual(columns.slice(6), ['用户支付金额', '点击次数', '成交件数', '直播间数', '带货达人']);
    assert.deepEqual(rows[0].values.slice(6), ['', '50-100', '0-5', '10-15', '主播甲、主播乙']);
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
    page.data.data_result[0].author_list = null;
    assert.equal(decodeRankPage('product', page, 2, 10, '直播榜').rows[0].values.at(-1), '');
});

function searchPage() {
    const cell = {
        rank: { index_values: { value: { unit: 5, value: 1 }, last_period_change: { unit: 5, value: 2 } } },
        product: { product: { product_id: '0101', product_name: '冬鞋', price_bin: '¥99', qr_code: 'PRIVATE' } },
        shop: { shop: { shop_id: '02', shop_name: '新店', shop_logo: 'PRIVATE' } },
        word_list: { str_list: ['冬季', '保暖\u00b7女鞋'] },
        pay_amt: { index_values: { extra_value: { lower: { unit: 3, value: 1250 }, upper: { unit: 3, value: 2300 } } } },
        search_show_ucnt: { index_values: { value: { unit: 5, value: 0 } } }
    };
    const table = {
        page_result: { page_no: 1, page_size: 10, total: 1 },
        data: [{ cell_info: cell, extra: 'PRIVATE' }]
    };
    return { st: 0, data: { module_data: { search_product_rank: { compass_general_table_value: table } } } };
}

test('搜索榜提取专属模块，按名次解析热搜词、商品曝光人数、搜索支付金额', () => {
    assert.deepEqual(decodeRankPage('product', searchPage(), 1, 10, '搜索榜'), {
        total: 1,
        columns: ['商品名称', '商品ID', '店铺名称', '店铺ID', '价格带', '排名变化', '商品曝光人数', '搜索用户支付金额', '热搜词'],
        rows: [{ label: '1', values: ['冬鞋', '0101', '新店', '02', '¥99', '+2', '0', '¥12.5-¥23', '冬季、保暖 女鞋'] }]
    });
});

test('搜索榜保留有正常排名的本店商品，仅移除额外置顶行', () => {
    const body = searchPage();
    const table = body.data.module_data.search_product_rank.compass_general_table_value;
    const cell = table.data[0].cell_info;
    cell.is_self = { value: { value: 1 } };
    assert.equal(decodeRankPage('product', body, 1, 10, '搜索榜').rows.length, 1);
    cell.is_self.value.value = 0;
    table.data.unshift({ cell_info: { is_self: { value: { value: 1 } } } });
    assert.equal(decodeRankPage('product', body, 1, 10, '搜索榜').rows[0].values[1], '0101');
});

test('拒绝接口与子榜不符、错页漏行、重复商品、无效店铺及非法列表', () => {
    for (const board of productBoards.filter(name => name !== '商品卡榜')) {
        assert.throws(() => decodeRankPage('product', productPage(), 1, 10, board), safeError);
    }
    assert.throws(() => decodeRankPage('product', detailPage(), 2, 10, '直播榜'), safeError);
    assert.throws(() => decodeRankPage('product', detailPage(true), 2, 10, '总榜'), safeError);
    assert.throws(() => decodeRankPage('product', detailPage(), 2, 10, ['总榜']), safeError);
    for (const mutate of [
        data => { data.page_result.page_no = 1; },
        data => { data.page_result.total++; },
        data => { data.data_result[0].product_info.rank++; },
        data => { data.data_result[0].product_info.shop_list = []; },
        data => { data.data_result[0].product_info.shop_list = 'PRIVATE'; },
        data => { data.data_result[0].author_list = 'PRIVATE'; },
        data => { data.data_result[0].author_list[0].nickname = 'https://PRIVATE'; },
        data => {
            data.page_result.total++;
            data.data_result.push(structuredClone(data.data_result[0]));
            data.data_result[1].product_info.rank++;
        }
    ]) {
        const body = detailPage(true);
        mutate(body.data);
        assert.throws(() => decodeRankPage('product', body, 2, 10, '直播榜'), safeError);
    }
    const body = searchPage();
    const cell = body.data.module_data.search_product_rank.compass_general_table_value.data[0].cell_info;
    cell.word_list.str_list = 'PRIVATE';
    assert.throws(() => decodeRankPage('product', body, 1, 10, '搜索榜'), safeError);
    delete cell.word_list;
    delete cell.product;
    assert.throws(() => decodeRankPage('product', body, 1, 10, '搜索榜'), safeError);
});

test('商家榜剔除置顶本店，保留尾页名次、六项指标与 TOP 商品', () => {
    const rank = {
        value: { unit: 5, value: 21 }, last_period_change: { unit: 5, value: -2 },
        extra_value: { first_on_rank: { value: 0 } }
    };
    const cells = {
        is_self: { value: { value: 0 } }, rank: { index_values: rank },
        shop: { shop: { shop_id: '007', shop_name: '女鞋店', image: 'PRIVATE' } },
        pay_amt: { index_values: { extra_value: { lower: { unit: 3, value: 50000 }, upper: { unit: 3, value: 65000 } } } },
        pay_cnt: { index_values: { value: { unit: 5, value: 3 } } },
        product_show_ucnt: {},
        pay_user_unit_price: { index_values: { value: { unit: 3, value: 19999 } } },
        product_click_ucnt: { index_values: { value: { unit: 5, value: 0 } } },
        pay_ucnt: { index_values: { value: { unit: 5, value: 2 } } },
        product_list: { product_list: [
            { product_id: '91', product_name: '鞋一', image: 'PRIVATE' },
            { product_id: '92', product_name: '鞋二' }
        ] }
    };
    const table = {
        page_result: { page_no: 2, page_size: 20, total: 21 },
        data: [{ cell_info: { is_self: { value: { value: 1 } } } }, { cell_info: cells }]
    };
    const body = { st: 0, data: { module_data: { search_shop_rank: { compass_general_table_value: table } } } };
    assert.deepEqual(decodeRankPage('merchant', body, 2, 20), {
        total: 21,
        columns: ['店铺名称', '店铺ID', '排名变化', '用户支付金额', '成交订单数', '商品曝光人数', '客单价',
            '商品点击人数', '成交人数', 'TOP成交商品', 'TOP成交商品ID'],
        rows: [{ label: '21', values: ['女鞋店', '007', '-2', '¥500-¥650', '3', '', '¥199.99', '0', '2', '鞋一、鞋二', '91、92'] }]
    });
    table.data.shift();
    rank.extra_value.first_on_rank.value = 1;
    assert.equal(decodeRankPage('merchant', body, 2, 20).rows[0].values[2], '新上榜');
    cells.product_list.product_list = 'PRIVATE';
    assert.throws(() => decodeRankPage('merchant', body, 2, 20), safeError);
});

test('拒绝错页、漏行、异常表头、排名及指标，错误不回显原始响应', () => {
    const invalid = [
        data => { data.page_result.page_no = 2; },
        data => { data.page_result.page_size = 20; },
        data => { data.page_result.total = 0; },
        data => { data.page_result.total = 201; },
        data => { data.page_result.total = 2; },
        data => { data.card_list[0].rank = 2; },
        data => { data.card_list[0].product_info.name = ' //PRIVATE'; },
        data => { data.card_list[0].product_info.name = '\u00b7//PRIVATE'; },
        data => { data.card_list[0].shop_info.shop_name = 'data:image/PRIVATE'; },
        data => { data.card_list[0].pay_amt.value_range = 'PRIVATE'; },
        data => { data.data_head[0].index_display = '商品名称'; },
        data => { data.data_head[0].index_name = 'click'; },
        data => { data.data_head = []; },
        data => { data.card_list = null; }
    ];
    for (const mutate of invalid) {
        const body = productPage();
        mutate(body.data);
        assert.throws(() => decodeRankPage('product', body, 1, 10), safeError);
    }
    assert.throws(() => decodeRankPage('PRIVATE', productPage(), 1, 10), safeError);
    assert.throws(() => decodeRankPage('product', { st: 1, msg: 'PRIVATE' }, 1, 10), safeError);
    const body = productPage();
    body.data.page_result.page_size = 1;
    assert.throws(() => decodeRankPage('product', body, 1, 1), safeError);
});
