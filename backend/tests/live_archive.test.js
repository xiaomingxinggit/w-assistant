const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sessionMetrics, productMetrics, plan, dates, eligible, parseRoom } = require('../src/collector/live-archive/report');
const { shop, id, start, end, listed, sample } = require('./live_archive_fixture');

test('按北京时间的开播日筛选已结束自营场次，跨夜只收一次，拒绝串店、未知配置与重复店铺', () => {
    const job = { from: '2026-11-01', to: '2026-12-18', shops: [shop] };
    const today = '2026-12-18';
    assert.equal(dates(plan(job, today)).length, 48);
    for (const invalid of [{ shops: ['别店'] }, { shops: [shop, shop] }, { shops: [] }, { from: '2026-11-31' },
        { to: '2026-12-19' }, { to: '2026-10-31' }, { token: 'other' }]) assert.throws(() => plan({ ...job, ...invalid }, today));
    const input = listed();
    assert.equal(eligible(input, '2026-11-02', shop, '1234').room.live_room_id, id);
    assert.equal(eligible(input, '2026-11-03', shop, '1234'), null);
    assert.throws(() => eligible(input, '2026-11-02', shop, '321'), /账号|店铺/);
    input.room.room.live_status = 2;
    assert.equal(eligible(input, '2026-11-02', shop, '1234'), null);
});

test('保留两个固定成交金额和所有 31 项场次、21 项商品配置，按商品 ID 合并乱序分页', () => {
    const source = sample();
    assert.equal(Object.keys(sessionMetrics).length, 31);
    assert.equal(Object.keys(productMetrics).length, 21);
    const { summary, products } = parseRoom(shop, source);
    assert.equal(summary.场次ID, id);
    assert.equal(summary.开播时间, start * 1000);
    assert.equal(summary.下播时间, end * 1000);
    assert.equal(summary.开播日期, Date.parse('2026-11-02T00:00:00+08:00'));
    assert.equal(summary.直播间成交金额, 500.2);
    assert.equal(summary['直播间成交金额(含异常交易)'], 800.9);
    assert.equal(summary.直播间用户支付金额, 123.45);
    assert.equal(summary.退款金额占比, 0.123);
    assert.equal(summary.违规次数, null);
    assert.equal(summary.人均观看时长, 123);
    assert.equal(products.length, 3);
    for (const row of products) {
        const i = Number(row.商品ID.at(-1));
        assert.equal(row.商品名称, '商品' + i);
        assert.equal(row.场次ID, id);
        assert.equal(row.商品曝光人数, 10 + i);
        assert.equal(row.累计成交件数, 10 + i);
        assert.equal(row.退款订单数, 10 + i);
        assert.equal(row.直播间上架时间, start * 1000);
        assert.equal(row.到手价, 123.45);
    }
});

test('缺项、混店、分页中断、商品重复和单位变化时不把半份场次标为成功', () => {
    for (const breakIt of [
        s => s.products.pop(), s => s.products[0].data_result[1].product_id = s.products[0].data_result[0].product_id,
        s => s.products[1].page_result.total++, s => delete s.products[0].data_result[0].market_price,
        s => s.core[0].core_data.pop(), s => s.core[0].core_data[0].value.unit = 'date',
        s => s.base.nickname = '其他店', s => s.base.is_self = false, s => s.room.live_room_id = Number(id),
        s => s.day = '2026-11-03', s => s.core[1].pay_amt.value++
    ]) {
        const s = sample();
        breakIt(s);
        assert.throws(() => parseRoom(shop, s));
    }
});
