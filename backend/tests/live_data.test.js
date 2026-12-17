const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: tick } = require('node:timers/promises');
const { listenLiveData } = require('../src/collector/live-data');
const { MetricsCalculator } = require('../src/calculator/engine');

const origin = 'https://compass.jinritemai.com';
const roomId = '7123456789012345678';
const shop = 'chikoku官方旗舰店';
const dashboard = origin + '/screen/live/shop?live_room_id=' + roomId;
const fields = values => Object.entries(values).map(([index_name, value]) => ({ index_name, value: { value } }));
const core = (amount = 68000) => ({
    pay_amt: { value: amount }, current_cnt: { value: 78 },
    core_data: fields({
        gpm: 120000, watch_pay_ucnt_ratio: 0.06, avg_watch_duration: 52, stat_cost: 1300,
        old_fans_pay_ucnt_ratio: 0.12, interact_watch_ucnt_ratio: 0.08,
        follow_anchor_watch_ucnt_ratio: 0.01, real_refund_amt_ratio: 0.04
    })
});
const products = (amount = 34000) => {
    const index_data = fields({
        pay_amt: amount, product_show_ucnt: 500, product_click_ucnt: 49,
        product_show_click_ucnt_ratio: 0.098, product_click_pay_ucnt_ratio: 0.05, gpm: 68000
    });
    return {
        data_head: index_data.map(({ index_name }) => ({ index_name })),
        data_result: [{ product_id: '33', title: '测试商品', index_data }],
        page_result: { total: 1, page_no: 0, page_size: 20 }
    };
};

function fixture(role = 'metrics', target = shop) {
    const page = new EventEmitter();
    const frame = {};
    page.mainFrame = () => frame;
    page.url = () => dashboard + (role === 'products' ? '#product' : '#data');
    const events = [];
    const errors = [];
    const capture = listenLiveData(page, { role, roomId, shop: target,
        onEvent: event => events.push(event), onError: message => errors.push(message) });
    function request(name, data, opts = {}) {
        const url = (opts.origin || origin) + '/compass_api/shop/live/live_screen/' + name +
            '?room_id=' + roomId + (opts.query ?? '&sort_field=pay_amt&is_asc=false');
        const req = { url: () => url, frame: () => opts.frame || frame,
            method: () => opts.body ? 'POST' : 'GET', postDataJSON: () => opts.body };
        const response = {
            url: req.url, frame: req.frame, request: () => req, ok: () => opts.ok ?? true,
            json: async () => ({ st: opts.code || 0, data: await data })
        };
        page.emit('request', req);
        return () => page.emit('response', response);
    }
    const send = async (...args) => {
        request(...args)();
        await tick();
    };
    return { page, frame, capture, events, errors, request, send };
}

test('直播页只采集本页本房间完整八项，保留基础信息、讲解和评论', async () => {
    const { page, send, capture, events, errors } = fixture();
    await send('product_list', products());
    await send('core_data', core(), { frame: {} });
    await send('core_data', core(), { origin: 'https://other.example' });
    await send('core_data', core(), { query: '&live_room_id=100' });
    await send('core_data', core(), { body: { room_id: '123' } });
    await send('core_data', { ...core(), room_id: '123' });
    await send('core_data', { ...core(), core_data: core().core_data.slice(1) });
    await send('core_data', { ...core(), core_data: [...core().core_data.slice(1), core().core_data[1]] });
    await send('core_data', { ...core(), pay_amt: null });
    await send('core_data', core(), { ok: false });
    await send('core_data', core(), { code: 2001 });
    await send('core_data', Promise.reject(new Error('网络中断')));
    assert.equal(capture.ready(), false);
    assert.deepEqual(events, []);
    await send('live_base_info', { nickname: shop, live_status: 2 });
    await send('core_data', core());
    await send('product_explain_detail', { product_id: '123', pay_amt: { value: 1234 } });
    await send('professional/comment', { comments: [{ id: 'hello', content: '测试' }] });
    assert.deepEqual(events.map(e => e.eventType), ['ROOM_BASE_INFO', 'CORE_METRICS', 'EXPLAINING_PRODUCT', 'LIVE_COMMENTS']);
    assert.ok(events.every(e => e.roomId === roomId && e.shopName === shop && e.eventId && Date.parse(e.timestampIso)));
    assert.equal(capture.ready(), true);
    assert.equal(events[1].indexSelected.length, 8);
    assert.equal(events[1].ad_cost_yuan, 13);
    assert.equal(events[1].gmv_amount_yuan, 680);
    assert.equal(events[1].online_viewers_count, 78);
    assert.equal(events[2].product_pay_amount_yuan, 12.34);
    page.url = () => dashboard + '&live_room_id=123';
    await send('core_data', core(900));
    assert.equal(events.length, 4);
    assert.deepEqual(errors, []);
});

test('实时评论按房间和消息编号去重，保留晚到的批次与内容相同的不同弹幕', async () => {
    const { request, send, events } = fixture();
    const first = { msg_id: '7720000000000000001', nick_name: '顾客\u00b7甲', content: '尺码\u00b7表', create_time: 1800000000 };
    const second = { ...first, msg_id: '7720000000000000002', create_time: 1800000001000 };
    const late = request('professional/comment', { comments: [first, null, { content: '  ' }] });
    await send('professional/comment', { comments: [second, second] });
    late();
    await tick();
    assert.equal(events.length, 2);
    const calculator = new MetricsCalculator();
    for (const event of events) calculator.handleEvent(event);
    calculator.handleEvent({ ...events[0], eventId: 'replay' });
    calculator.handleEvent({ ...events[0], eventId: 'other', roomId: '2222' });
    const [room, other] = calculator.getDashboardSnapshot().rooms;
    assert.deepEqual(room.recentComments.map(c => c.commentId), [second.msg_id, first.msg_id]);
    assert.deepEqual(room.recentComments[1], {
        commentId: first.msg_id, userNickname: '顾客 甲', content: '尺码 表', timestampMs: 1800000000000
    });
    assert.equal(other.recentComments.length, 1);
    const batch = Array.from({ length: 65 }, (_, i) => ({ commentId: String(i), content: '测试', timestampMs: 1800000002000 + i }));
    calculator.handleEvent({ eventType: 'LIVE_COMMENTS', roomId, comments: batch });
    const [latest] = calculator.getDashboardSnapshot().rooms;
    assert.equal(latest.recentComments.length, 50);
    assert.equal(latest.recentComments[0].commentId, '64');
    assert.equal(latest.recentComments.at(-1).commentId, '15');
});

test('商品页核对六项、支付金额倒序和空结果，保留实时报表序号', async () => {
    const { send, capture, events } = fixture('products');
    await send('live_base_info', { nickname: shop, live_status: 2 });
    await send('core_data', core());
    await send('product_list', products(), { query: '&sort_field=pay_amt&is_asc=true' });
    await send('product_list', products(), { query: '&sort_field=other' });
    await send('product_list', { ...products(), data_head: products().data_head.slice(1) });
    await send('product_list', { ...products(), data_result: [] });
    assert.equal(capture.ready(), false);
    assert.deepEqual(events, []);
    await send('product_list', products());
    const data = products(1200);
    await send('product_list', { ...data, index_selected: data.data_head.map(row => row.index_name),
        sort_field: 'pay_amt', is_asc: false }, { query: '' });
    await send('product_list', { ...products(), data_result: [], page_result: { total: 0 } });
    assert.equal(capture.ready(), true);
    assert.ok(events.every(e => e.eventType === 'PRODUCT_LIST' && e.productReportIntervalMinutes === 0));
    assert.deepEqual(events.map(e => e.productReportSequence), [1, 2, 3]);
    assert.equal(events[0].products[0].product_pay_amount_yuan, 340);
    assert.equal(events[1].products[0].product_pay_amount_yuan, 12);
    assert.deepEqual(events[2].products, []);
    assert.equal(events[2].page.total, 0);
});

test('刷新或关闭后废弃未完成的数据，重复通知、慢请求和迟到响应均不回写', async () => {
    const { page, frame, send, capture, events, request } = fixture();
    const first = request('core_data', core(900));
    const second = request('core_data', core(800));
    second();
    second();
    first();
    await tick();
    assert.equal(capture.ready(), true);
    assert.deepEqual(events.map(e => e.gmv_amount_yuan), [8]);
    const pending = Promise.withResolvers();
    request('core_data', pending.promise)();
    const oldRequest = request('core_data', core(300));
    page.emit('framenavigated', frame);
    pending.resolve(core(200));
    oldRequest();
    await tick();
    assert.equal(capture.ready(), false);
    assert.equal(events.length, 1);
    await send('core_data', core(400));
    assert.equal(capture.ready(), true);
    const late = Promise.withResolvers();
    request('core_data', late.promise)();
    capture.stop();
    late.resolve(core(500));
    await tick();
    assert.equal(capture.ready(), false);
    assert.deepEqual(events.map(e => e.gmv_amount_yuan), [8, 4]);
    assert.equal(page.eventNames().length, 0);
});

test('每个窗口的店铺与采集状态独立，明确返回另一家店时立即停报', async () => {
    const first = fixture('products');
    const second = fixture('products', '');
    await second.send('live_base_info', { nickname: '另一家店' });
    await first.send('product_list', products(1200));
    await second.send('product_list', products(1300));
    await first.send('live_base_info', { shop_name: '另一家店', nickname: '其他主播' });
    await first.send('product_list', products(1400));
    assert.equal(first.capture.ready(), false);
    assert.equal(second.capture.ready(), true);
    assert.deepEqual(first.events.map(e => e.shopName), [shop]);
    assert.deepEqual(second.events.map(e => e.shopName), ['另一家店']);
    assert.equal(first.errors.length, 1);
    assert.match(first.errors[0], /店铺/);
    second.page.emit('close');
    assert.equal(second.capture.ready(), false);
});

test('无效字段不会伪装成完整指标，零支付与零转化仍是有效数据', async () => {
    const live = fixture();
    const invalid = core();
    invalid.core_data[0].value = {};
    await live.send('core_data', invalid);
    assert.equal(live.capture.ready(), false);
    const zero = core(0);
    zero.core_data[0].value = { value: 0 };
    await live.send('core_data', zero);
    assert.equal(live.capture.ready(), true);
    assert.deepEqual(live.events.map(e => [e.gmv_amount_yuan, e.gpm_amount_yuan]), [[0, 0]]);

    const goods = fixture('products');
    await goods.send('product_list', products(), { query: '&sort_field=pay_amt&is_asc=unknown' });
    await goods.send('product_list', { ...products(), data_result: [{}] });
    assert.equal(goods.capture.ready(), false);
    await goods.send('product_list', products(0));
    assert.equal(goods.capture.ready(), true);
    assert.deepEqual(goods.events.map(e => e.products[0].product_pay_amount_yuan), [0]);
});
