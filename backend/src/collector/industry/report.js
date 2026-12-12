const { createHash } = require('node:crypto');
const { ReportError } = require('../qianchuan-browser/network');

const rankingCategory = '鞋靴箱包 / 鞋靴 / 女鞋';
const productBoards = Object.freeze([
    '总榜', '搜索榜', '直播榜', '商品卡榜', '达人带货榜', '短视频榜', '实时爆品挖掘榜', '退后购买榜', '同行低退榜'
]);
const shopIdHashes = Object.freeze({
    chikoku官方旗舰店: '0edfd315388946d51e6d429be50e70380e6f1f88cadb9dff26f7b08ea0663243',
    chikoku鞋类旗舰店: 'd23684aebc002308da2f46e34994917fad56edc76094c28f14afcbde2bf45fe5',
    chikoku女鞋旗舰店: '6130ad15b7d9c23dffea1d0b919812dc6160c9dda075e6ad2c9c10778fed0325'
});

function matchesAccount(name, id, hashes = shopIdHashes) {
    if (typeof name !== 'string' || !Object.hasOwn(hashes, name) || typeof id !== 'string' || !/^\d+$/.test(id)) return false;
    return createHash('sha256').update(name + ':' + id).digest('hex') === hashes[name];
}

const dayMs = 86400000;
const periods = {
    实时: { days: 1, dateType: '1' },
    近1天: { days: 1, dateType: '20' },
    近7天: { days: 7, dateType: '21' },
    近30天: { days: 30, dateType: '23' }
};

function preset(kind, period, board) {
    if (kind !== 'product' && kind !== 'merchant') throw new ReportError('请选择商品榜或商家榜');
    if (kind === 'product' ? !productBoards.includes(board) : board !== undefined) {
        throw new ReportError('商品榜单类型无效');
    }
    if (typeof period !== 'string' || !Object.hasOwn(periods, period) || (kind === 'merchant' && period === '实时') ||
        (board === '实时爆品挖掘榜' && period !== '实时')) {
        throw new ReportError('榜单周期无效');
    }
    return periods[period];
}

function selection(input, { archived = false } = {}) {
    const { kind, period, board = kind === 'product' ? '商品卡榜' : undefined } = input;
    const presetPeriod = preset(kind, period, board);
    if (kind === 'product') {
        if (input.carrier !== undefined) throw new ReportError('商品榜不支持经营载体');
        return { query: { kind, board, period }, ...presetPeriod };
    }
    const { carrier = archived ? '商品卡' : '不限' } = input;
    if (carrier !== '不限' && !(archived && carrier === '商品卡')) {
        throw new ReportError('经营载体无效');
    }
    return { query: { kind, carrier, period }, ...presetPeriod };
}

function rankTarget(input, now = Date.now()) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(input, 'kind') ||
        !Object.hasOwn(input, 'period') || Object.keys(input).some(key => !['kind', 'board', 'carrier', 'period'].includes(key))) {
        throw new ReportError('行业榜单只支持榜单类型、榜单和周期');
    }
    const { query, days, dateType } = selection(input);
    const end = Number(now) + 8 * 3600000 - (query.period === '实时' ? 0 : dayMs);
    const day = time => new Date(time).toISOString().slice(0, 10);
    return { ...query, from: day(end - (days - 1) * dayMs), to: day(end), dateType, category: rankingCategory };
}

function observedTarget(target, dateType, endDate) {
    const period = Object.keys(periods).find(key => periods[key].dateType === dateType);
    if (!period || (period === '实时' && target.kind !== 'product') ||
        !/^\d{4}\/\d{2}\/\d{2} 00:00:00$/.test(endDate)) return null;
    const end = Date.parse(endDate.slice(0, 10).replaceAll('/', '-'));
    if (!Number.isFinite(end)) return null;
    const query = { kind: target.kind, period };
    if (target.kind === 'product') query.board = target.board;
    return rankTarget(query, end + (period === '实时' ? 0 : dayMs));
}

function text(value) {
    const result = typeof value === 'string' ? value.replaceAll('\u00b7', ' ') : null;
    if (result === null || /:\/\/|^\s*\/\/|data:image\//i.test(result)) {
        throw new ReportError('榜单字段缺失或异常');
    }
    return result;
}

function required(value) {
    const result = text(value).trim();
    if (!result) throw new ReportError('榜单字段为空');
    return result;
}

function checkedColumns(names) {
    if (!Array.isArray(names) || !names.length) throw new ReportError('榜单缺少表头');
    const columns = Array.from(names, required);
    if (new Set(columns).size !== columns.length || columns.includes('排名') || columns.includes('名次')) {
        throw new ReportError('榜单列名重复或异常');
    }
    return columns;
}

function checkId(ids, id) {
    if (ids.has(id)) throw new ReportError('榜单出现重复 ID');
    ids.add(id);
}

const merchantMetrics = [
    ['pay_amt', '用户支付金额'], ['pay_cnt', '成交订单数'], ['product_show_ucnt', '商品曝光人数'],
    ['pay_user_unit_price', '客单价'], ['product_click_ucnt', '商品点击人数'], ['pay_ucnt', '成交人数']
];

const boardMetrics = {
    总榜: [
        ['new_pay_amt', '用户支付金额'], ['product_click_cnt', '点击次数'],
        ['product_click_pay_cnt_ratio', '点击成交转化率'], ['pay_combo_cnt', '成交件数']
    ],
    直播榜: [
        ['pay_amt', '用户支付金额'], ['product_click_cnt', '点击次数'],
        ['pay_combo_cnt', '成交件数'], ['live_room_cnt', '直播间数']
    ],
    搜索榜: [['search_show_ucnt', '商品曝光人数'], ['pay_amt', '搜索用户支付金额']]
};

function productMetrics(head) {
    if (!Array.isArray(head) || !head.length) throw new ReportError('商品榜指标表头缺失');
    const metrics = Array.from(head, item => [required(item?.index_name), required(item?.index_display)]);
    if (new Set(metrics.map(([key]) => key)).size !== metrics.length) throw new ReportError('商品榜指标重复');
    return metrics;
}

function format(item) {
    const value = item?.value;
    if (!Number.isFinite(value)) return '';
    switch (item.unit) {
        case 'price': case 3: return '¥' + value / 100;
        case 'ratio': case 4: return Number((value * 100).toFixed(8)) + '%';
        case 'number': case 5: return String(value);
        default: return '';
    }
}

function metric(cell) {
    const index = cell?.index_values;
    const { lower, upper } = index?.extra_value ?? {};
    const range = cell?.value_range ?? [lower, upper];
    if (!Array.isArray(range)) throw new ReportError('榜单指标格式异常');
    return range.map(format).filter(Boolean).join('-') || format(index?.value);
}

function change(first, item) {
    if (first) return '新上榜';
    const value = format(item);
    return value && item.value > 0 ? '+' + value : value;
}

function listText(items, field) {
    if (!Array.isArray(items)) throw new ReportError('榜单列表字段异常');
    return items.map(item => required(field ? item?.[field] : item)).join('、');
}

function rankChange(rank) {
    return change(rank.extra_value?.first_on_rank?.value === 1, rank.last_period_change);
}

function productFields(entry, board) {
    if (board === '搜索榜') {
        const info = entry.product?.product;
        const shop = entry.shop?.shop;
        return [required(info?.product_name), required(info.product_id), required(shop?.shop_name), required(shop.shop_id),
            text(info.price_bin ?? '').trim(), rankChange(entry.rank.index_values)];
    }
    const info = entry.product_info;
    const card = board === '商品卡榜';
    const shops = card ? [entry.shop_info] : info?.shop_list;
    if (!Array.isArray(shops) || !shops.length) throw new ReportError('商品榜缺少店铺信息');
    return [required(info?.name), required(info.id), listText(shops, 'shop_name'), listText(shops, 'shop_id'),
        text(info.price_bin ?? '').trim(), change(card ? entry.newly_on_ranking : info.newly_on_ranking, entry.promote)];
}

function decodeRankPage(kind, body, pageNo, pageSize, board = '商品卡榜') {
    if (kind !== 'product' && kind !== 'merchant') throw new ReportError('榜单类型无效');
    if (body?.st !== 0) throw new ReportError('罗盘未成功返回榜单');
    const product = kind === 'product';
    const card = product && board === '商品卡榜';
    if (product && !card && (typeof board !== 'string' || !Object.hasOwn(boardMetrics, board))) {
        throw new ReportError('该商品榜单不支持接口解析');
    }
    const general = !product || board === '搜索榜';
    const moduleName = product ? 'search_product_rank' : 'search_shop_rank';
    const table = general ? body.data?.module_data?.[moduleName]?.compass_general_table_value : body.data;
    const page = table?.page_result;
    const total = page?.total;
    if (!Number.isSafeInteger(pageNo) || pageNo < 1 || pageSize !== (product ? 10 : 20) ||
        page?.page_no !== pageNo || page.page_size !== pageSize || !Number.isSafeInteger(total) ||
        total > 200 || total <= (pageNo - 1) * pageSize) {
        throw new ReportError('榜单分页信息异常');
    }
    const offset = (pageNo - 1) * pageSize;
    const metrics = card ? productMetrics(table.data_head) : product ? boardMetrics[board] : merchantMetrics;
    const labels = metrics.map(([, label]) => label);
    if (product && board === '直播榜') labels.push('带货达人');
    if (product && board === '搜索榜') labels.push('热搜词');
    const columns = checkedColumns(product
        ? ['商品名称', '商品ID', '店铺名称', '店铺ID', '价格带', '排名变化', ...labels]
        : ['店铺名称', '店铺ID', '排名变化', ...labels, 'TOP成交商品', 'TOP成交商品ID']);
    const list = general ? table.data : card ? table.card_list : table.data_result;
    if (!Array.isArray(list)) throw new ReportError('榜单列表缺失');
    const expected = Math.min(pageSize, total - offset);
    const cells = general ? list.map(row => row?.cell_info) : list;
    const entries = general && (!product || cells.length > expected)
        ? cells.filter(cell => cell?.is_self?.value?.value !== 1) : cells;
    if (entries.length !== expected) throw new ReportError('榜单分页条数不符');
    const ids = new Set();
    const rows = Array.from(entries, (entry, i) => {
        const rank = entry?.rank?.index_values;
        const position = general ? rank?.value?.value : card ? entry?.rank : entry?.product_info?.rank;
        if (position !== offset + i + 1) throw new ReportError('榜单排名缺失或不连续');
        if (product && ((board === '总榜' && ('live_room_cnt' in entry || 'author_list' in entry)) ||
            (board === '直播榜' && ('new_pay_amt' in entry || 'product_click_pay_cnt_ratio' in entry)))) {
            throw new ReportError('榜单指标与所选商品榜不符');
        }
        const shop = entry.shop?.shop;
        const values = product ? productFields(entry, board) :
            [required(shop?.shop_name), required(shop.shop_id), rankChange(rank)];
        checkId(ids, values[1]);
        values.push(...metrics.map(([key]) => metric(entry[key])));
        if (!product) {
            const products = entry.product_list?.product_list ?? [];
            values.push(listText(products, 'product_name'), listText(products, 'product_id'));
        } else if (board === '直播榜') values.push(listText(entry.author_list ?? [], 'nickname'));
        else if (board === '搜索榜') values.push(listText(entry.word_list?.str_list ?? []));
        return { label: String(position), values };
    });
    return { columns, rows, total };
}

function validInstant(value) {
    return typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString() === value;
}

function parseRanking(report) {
    const { kind, category, shop, from, to, fetchedAt, rowCount, rows } = report ?? {};
    const { query, days } = selection(report ?? {}, { archived: true });
    if (typeof shop !== 'string' || !Object.hasOwn(shopIdHashes, shop) || category !== rankingCategory) {
        throw new ReportError('榜单店铺或类目无效');
    }
    const validDay = day => typeof day === 'string' && validInstant(day + 'T00:00:00.000Z');
    if (!validDay(from) || !validDay(to) || !validInstant(fetchedAt) || Date.parse(to) - Date.parse(from) !== (days - 1) * dayMs) {
        throw new ReportError('榜单日期无效或与周期不符');
    }
    const columns = checkedColumns(report.columns);
    if (!Array.isArray(rows) || !rows.length || rows.length > 200 || (rowCount !== undefined && rowCount !== rows.length)) {
        throw new ReportError('榜单条数无效');
    }
    const ids = new Set();
    const idColumn = columns.indexOf(kind === 'product' ? '商品ID' : '店铺ID');
    const entries = Array.from(rows, (row, i) => {
        if (row?.label !== String(i + 1)) throw new ReportError('榜单排名缺失或不连续');
        if (!Array.isArray(row.values) || row.values.length !== columns.length) throw new ReportError('榜单列数异常');
        const values = Array.from(row.values, text);
        if (idColumn !== -1) checkId(ids, required(values[idColumn]));
        return { label: row.label, values };
    });
    return { ...query, category, shop, from, to, fetchedAt, columns, rowCount: entries.length, rows: entries };
}

function csvCell(value) {
    let cell = text(value);
    if (/^[\t\r\n]|^\s*[=+\-@＝＋－＠]|^\d{16,}$/u.test(cell)) cell = "'" + cell;
    return /[",\r\n]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell;
}

function rankingCsv({ columns, rows }) {
    const table = [['排名', ...columns], ...rows.map(({ label, values }) => [label, ...values])];
    return '\uFEFF' + table.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

module.exports = { rankTarget, observedTarget, decodeRankPage, matchesAccount, rankingCategory, productBoards, parseRanking, rankingCsv };
