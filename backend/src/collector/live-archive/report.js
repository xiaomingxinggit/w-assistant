const { shops } = require('../qianchuan-browser/shop');
const { ReportError } = require('../qianchuan-browser/network');

const origin = 'https://compass.jinritemai.com';
const sessionMetrics = {
    current_cnt: ['平均在线人数', 'number'],
    watch_cnt_show_ratio: ['曝光-观看率(次数)', 'ratio'],
    watch_ucnt: ['累计观看人数', 'number'],
    live_show_cnt: ['曝光次数', 'number'],
    avg_watch_duration: ['人均观看时长', 'time'],
    avg_min_comment_cnt: ['平均评论次数(分钟)', 'number'],
    interact_watch_ucnt_ratio: ['观看-互动率(人数)', 'ratio'],
    follow_anchor_ucnt: ['新增粉丝数', 'number'],
    follow_anchor_watch_ucnt_ratio: ['观看-关注率(人数)', 'ratio'],
    fans_club_join_ucnt: ['新加直播团人数', 'number'],
    fans_club_join_watch_ucnt_ratio: ['观看-加直播团率(人数)', 'ratio'],
    ecom_live_ecf_joinclub_ucnt_td: ['新加购物团人数', 'number'],
    ecf_club_join_watch_ucnt_ratio: ['观看-加购物团率(人数)', 'ratio'],
    pay_amt: ['直播间用户支付金额', 'price'],
    pay_ucnt: ['成交人数', 'number'],
    gpm: ['千次观看用户支付金额', 'price'],
    watch_pay_ucnt_ratio: ['观看-成交率(人数)', 'ratio'],
    product_click_pay_ucnt_ratio: ['商品点击-成交率(人数)', 'ratio'],
    real_refund_amt: ['退款金额', 'price'],
    real_refund_amt_ratio: ['退款金额占比', 'ratio'],
    pay_deposit_pre_order_amt: ['预售全款金额', 'price'],
    pay_combo_cnt: ['成交件数', 'number'],
    old_fans_pay_ucnt_ratio: ['成交老粉占比', 'ratio'],
    livetoind_pay_amt: ['指示器用户支付金额', 'price'],
    stat_cost: ['投放消耗(店铺绑定)', 'price'],
    ad_costed_amt: ['投放消耗(店铺被投)', 'price'],
    use_coupon_pay_amt: ['消费券引导支付金额', 'price'],
    coupon_pay_amt_ratio: ['消费券引导支付占比', 'ratio'],
    platform_coupon_amount: ['消费券补贴金额', 'price'],
    platform_coupon_cnt: ['消费券使用量', 'number'],
    punish_cnt: ['违规次数', 'number']
};
const productMetrics = {
    product_bind_time: ['直播间上架时间', 'date'],
    market_price: ['到手价', 'price'],
    explain_cnt: ['讲解次数', 'number'],
    product_show_ucnt: ['商品曝光人数', 'number'],
    product_click_ucnt: ['商品点击人数', 'number'],
    product_show_click_ucnt_ratio: ['曝光-点击转化率', 'ratio'],
    product_show_pay_ucnt_ratio: ['曝光-成交转化率', 'ratio'],
    product_click_pay_ucnt_ratio: ['点击-成交转化率', 'ratio'],
    gpm: ['商品千次曝光成交', 'price'],
    pay_amt: ['累计成交金额', 'price'],
    avg_max_pay_amt_min: ['分钟最高成交金额', 'price'],
    pay_combo_cnt: ['累计成交件数', 'number'],
    pay_cnt: ['累计成交订单数', 'number'],
    create_cnt: ['创建订单数', 'number'],
    create_pay_ucnt_ratio: ['订单支付率', 'ratio'],
    pay_deposit_pre_order_cnt: ['预售订单数', 'number'],
    presale_depay_deamt: ['预售定金金额', 'price'],
    pay_deposit_pre_order_amt: ['预售全款金额', 'price'],
    refund_cnt: ['退款订单数', 'number'],
    real_refund_amt: ['退款金额', 'price'],
    refund_rate: ['退款率', 'ratio']
};
const coupons = ['use_coupon_pay_amt', 'coupon_pay_amt_ratio', 'platform_coupon_amount', 'platform_coupon_cnt'];
const day = time => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
const validId = id => typeof id === 'string' && /^[1-9]\d{0,29}$/.test(id);
const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s;

function plan(input, today = day(Date.now())) {
    const { from, to, shops: selected } = input || {};
    if (!validDate(from) || !validDate(to) || from > to || to > today ||
        Object.keys(input).some(k => !['from', 'to', 'shops'].includes(k))) throw new ReportError('请选择有效的开播日期。');
    if (!Array.isArray(selected) || !selected.length || selected.some(v => !shops.includes(v)) ||
        new Set(selected).size !== selected.length) throw new ReportError('请选择要同步的直播间。');
    return { from, to, shops: selected };
}

function dates({ from, to }) {
    const list = [];
    for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) list.push(day(t));
    return list;
}

function eligible(cell, date, shop, authorId) {
    const room = cell?.room?.room;
    if (!validId(room?.live_room_id) || !Number.isInteger(room.live_start_ts)) throw new ReportError('无法识别罗盘直播场次。');
    if (!authorId || room.author?.author_id !== authorId || room.author?.nick_name !== shop) {
        throw new ReportError('场次与自营账号不一致，请重新核对店铺。');
    }
    if (!Number.isSafeInteger(room.live_status)) throw new ReportError('缺少直播状态，请重试。');
    if (day(room.live_start_ts * 1000) !== date || room.live_status !== 4) return null;
    if (cell.show_big_screen?.value?.value !== 1) throw new ReportError('该场直播的罗盘大屏不可用。');
    if (![0, 1].includes(cell.is_activity_room?.value?.value)) throw new ReportError('场次缺少活动标记。');
    return { day: date, activity: cell.is_activity_room.value.value === 1, room };
}

function groups(metrics, size, activity = true) {
    const keys = Object.keys(metrics).filter(key => activity || !coupons.includes(key));
    const result = [];
    for (let i = 0; i < keys.length; i += size) result.push(keys.slice(i, i + size));
    return result;
}

function amount(metric, unit) {
    if (metric?.unit === 'nan') return null;
    if (!metric || metric.unit !== unit || !Number.isFinite(metric.value)) throw new ReportError('罗盘指标缺失或单位变化，请重新核对。');
    if (unit === 'price') return Number((metric.value / 100).toFixed(8));
    if (unit === 'date') return metric.value > 0 ? metric.value * 1000 : null;
    return metric.value;
}

function checkDictionary(raw, metrics, activity = true) {
    const names = raw?.index_groups?.flatMap(group => group.list.map(item => item.index_name));
    if (!names?.length || names.some(k => !Object.hasOwn(metrics, k)) ||
        Object.keys(metrics).some(k => !names.includes(k) && (activity || !coupons.includes(k)))) {
        throw new ReportError('罗盘指标配置已变化，已停止写入不完整的场次。');
    }
    return names;
}

function readCore(parts, activity) {
    const output = {};
    for (const part of parts) {
        const names = checkDictionary(part, sessionMetrics, activity);
        const pay = amount(part.pay_amt, 'price');
        const all = amount(part.pay_amt_all, 'price');
        if ('直播间成交金额' in output && (output.直播间成交金额 !== pay || output['直播间成交金额(含异常交易)'] !== all)) {
            throw new ReportError('各组场次金额不一致，请重试。');
        }
        output.直播间成交金额 = pay;
        output['直播间成交金额(含异常交易)'] = all;
        for (const item of part.core_data) {
            if (!part.index_selected.includes(item.index_name) || !names.includes(item.index_name)) throw new ReportError('场次指标与请求不一致。');
            const [label, unit] = sessionMetrics[item.index_name];
            if (Object.hasOwn(output, label)) throw new ReportError('场次指标重复。');
            output[label] = amount(item.value, unit);
        }
    }
    for (const [k, [label]] of Object.entries(sessionMetrics)) {
        if (Object.hasOwn(output, label)) continue;
        if (!activity && coupons.includes(k) && !parts[0]?.index_groups?.some(g => g.list.some(item => item.index_name === k))) output[label] = null;
        else throw new ReportError('场次指标不完整。');
    }
    return output;
}

function readProducts(parts) {
    const output = new Map(), sets = new Map();
    let total;
    for (const part of parts) {
        const page = part.page_result;
        if (!Number.isSafeInteger(page?.total) || page.total < 0 || page.total !== part.total_cnt ||
            (total != null && total !== page.total) || !Number.isInteger(page.page_size) || page.page_size <= 0) {
            throw new ReportError('罗盘商品总数发生变化，请重试。');
        }
        total = page.total;
        const keys = part.index_selected;
        checkDictionary(part, productMetrics);
        if (!keys?.length || keys.some(k => !Object.hasOwn(productMetrics, k))) throw new ReportError('商品指标与请求不一致。');
        const key = [...keys].sort().join(',');
        if (!sets.has(key)) sets.set(key, { ids: new Set(), page: 0, size: page.page_size });
        const batch = sets.get(key);
        const list = part.data_result || [];
        if (++batch.page !== page.page_no || batch.size !== page.page_size ||
            list.length !== Math.min(page.page_size, total - batch.ids.size)) throw new ReportError('罗盘商品分页缺失，请重试。');
        for (const row of list) {
            if (!validId(row.product_id) || batch.ids.has(row.product_id)) throw new ReportError('商品标识缺失或重复，请核对场次。');
            batch.ids.add(row.product_id);
            if (!output.has(row.product_id)) output.set(row.product_id, {
                商品ID: row.product_id, 商品名称: row.title, 购物车序号: row.room_cart_num ?? null
            });
            const record = output.get(row.product_id);
            if (!row.title || record.商品名称 !== row.title || record.购物车序号 !== (row.room_cart_num ?? null)) {
                throw new ReportError('各组返回的商品不一致，请重试。');
            }
            for (const k of keys) {
                const [label, unit] = productMetrics[k];
                if (Object.hasOwn(record, label)) throw new ReportError('商品指标重复。');
                record[label] = amount(row[k], unit);
            }
        }
    }
    const covered = new Set([...sets.keys()].flatMap(keys => keys.split(',')));
    if (total !== output.size || [...sets.values()].some(batch => batch.ids.size !== total) ||
        Object.keys(productMetrics).some(k => !covered.has(k))) throw new ReportError('商品页或指标不完整，请重试。');
    return [...output.values()];
}

function dashboardUrl(roomId) {
    return origin + '/screen/live/shop?' + new URLSearchParams({
        live_room_id: roomId, live_app_id: '1128', source: 'compass-live-detail', from_page: '/shop/live-detail'
    });
}

function parseRoom(shop, { day: date, room, base, activity, core, products }) {
    if (!shops.includes(shop) || !validId(room.live_room_id) || room.author?.nick_name !== shop ||
        !base.is_self || base.nickname !== shop || base.live_status !== 4 || room.live_status !== 4 ||
        !Number.isInteger(room.live_start_ts) || !Number.isInteger(base.live_start_ts) ||
        !Number.isInteger(room.live_end_ts) || !Number.isInteger(base.live_end_ts) ||
        room.live_end_ts <= room.live_start_ts || day(room.live_start_ts * 1000) !== date ||
        Math.abs(room.live_start_ts - base.live_start_ts) > 300 || Math.abs(room.live_end_ts - base.live_end_ts) > 300) {
        throw new ReportError('场次的账号、开播日或下播信息不一致，请复核罗盘。');
    }
    const common = {
        场次ID: room.live_room_id, 直播间: shop, 开播日期: Date.parse(date + 'T00:00:00+08:00'),
        开播时间: room.live_start_ts * 1000, 直播大屏: { text: '查看大屏', link: dashboardUrl(room.live_room_id) }
    };
    const goods = readProducts(products);
    const summary = {
        直播标题: room.live_room_title || shop, ...common, 下播时间: room.live_end_ts * 1000,
        大屏开播时间: base.live_start_ts * 1000, '直播时长(秒)': room.live_end_ts - room.live_start_ts,
        活动场次: activity ? '是' : '否', 商品数: goods.length, ...readCore(core, activity),
        同步标识: 'wa:live:' + room.live_room_id
    };
    return { summary, products: goods.map(item => ({
        ...item, ...common, 同步标识: 'wa:item:' + room.live_room_id + ':' + item.商品ID
    })) };
}

module.exports = { sessionMetrics, productMetrics, coupons, origin, day, plan, dates, eligible, groups, parseRoom, dashboardUrl };
