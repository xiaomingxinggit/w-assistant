const { sessionMetrics, productMetrics, groups } = require('../src/collector/live-archive/report');
const shop = 'chikoku官方旗舰店';
const id = '7720001234567890123';
const start = Date.parse('2026-11-02T23:30:00+08:00') / 1000;
const end = start + 7200;
function listed(value = id) {
    return {
        room: { room: { live_room_id: value, live_room_title: '测试场', live_start_ts: start, live_end_ts: end,
            live_duration: end - start, live_status: 4, author: { nick_name: shop, author_id: '1234' } } },
        is_activity_room: { value: { value: 1 } }, show_big_screen: { value: { value: 1 } }
    };
}

function response(metrics, keys) {
    const list = Object.entries(metrics).map(([index_name, [index_display]]) => ({ index_name, index_display }));
    return { index_groups: [{ list }], index_selected: keys, list };
}

function sample(value = id) {
    const number = (unit, offset = 0) => ({ unit, value: ({ price: 12345, ratio: 0.123, time: 123, date: start, number: 10 })[unit] + offset });
    const core = groups(sessionMetrics, 12).map(keys => {
        const result = response(sessionMetrics, keys);
        const core_data = result.list.filter(f => keys.includes(f.index_name))
            .map(f => ({ ...f, value: f.index_name === 'punish_cnt' ? { unit: 'nan', value: 0 } : number(sessionMetrics[f.index_name][1]) }));
        return { ...result, core_data, pay_amt: { unit: 'price', value: 50020 }, pay_amt_all: { unit: 'price', value: 80090 } };
    });
    const products = groups(productMetrics, 6).flatMap((keys, group) => {
        const result = response(productMetrics, keys);
        return [1, 2].map(page_no => {
            const items = (group % 2 === 1 ? [3, 2, 1] : [1, 2, 3]).slice((page_no - 1) * 2, page_no * 2);
            return {
                ...result, page_result: { page_no, page_size: 2, total: 3 }, total_cnt: 3,
                data_result: items.map(i => ({
                    product_id: '998800123456789000' + i, title: '商品' + i, room_cart_num: i,
                    ...Object.fromEntries(keys.map(k => [k, number(productMetrics[k][1], productMetrics[k][1] === 'number' ? i : 0)]))
                }))
            };
        });
    });
    return { day: '2026-11-02', room: listed(value).room.room, activity: true,
        base: { nickname: shop, is_self: true, live_status: 4, live_start_ts: start + 30, live_end_ts: end }, core, products };
}

module.exports = { shop, id, start, end, listed, sample };
