const { test } = require('node:test');
const assert = require('node:assert/strict');
const { shop, listed, sample } = require('./live_archive_fixture');
const { collectReports, reader } = require('../src/collector/live-archive/collect');
const { coupons, parseRoom, day } = require('../src/collector/live-archive/report');

const days = ['2026-11-02', '2026-11-03'];
const table = (name, cells, page_no = 1, total = cells.length) => ({
    module_data: { [name]: { compass_general_table_value: {
        page_result: { page_no, page_size: 1, total }, data: cells.map(cell_info => ({ cell_info }))
    } } }
});
function fakeRead(calls, data = sample()) {
    return async (endpoint, params) => {
        const key = endpoint.split('/').at(-1);
        calls.push([key, params]);
        if (key === 'author_list_v2') {
            assert.equal(params.account_type, '1');
            return table('author_data', [{ author_info: { author: data.room.author } }]);
        }
        if (key === 'live_room_detail_v2') {
            assert.equal(params.date_type, '2');
            assert.equal(params.begin_date, params.end_date);
            assert.equal(params.author_id, '1234');
            if (params.begin_date.startsWith('2026/11/03')) return table('shop_live_list_room_detail', [listed()]);
            const cell = params.page_no === '2' ? listed('7720001234567890124') : listed();
            if (params.page_no === '2') cell.room.room.live_status = 2;
            return table('shop_live_list_room_detail', [cell], Number(params.page_no), 2);
        }
        assert.equal(params.room_id, data.room.live_room_id);
        if (key === 'live_base_info') return data.base;
        if (key === 'core_data') {
            assert.ok(params.index_selected.split(',').length <= 12);
            return data.core.find(item => item.index_selected.join(',') === params.index_selected);
        }
        assert.equal(key, 'product_list_after_live');
        assert.ok(params.index_selected.split(',').length <= 6);
        return data.products.find(item => item.index_selected.join(',') === params.index_selected && item.page_result.page_no === Number(params.page_no));
    };
}

test('逐日读取自营分页，剔除未下播和重复跨日场次，恢复时复用已核对场次', async () => {
    const calls = [], statuses = [];
    const checkpoint = new Map();
    const run = () => collectReports({ shop, days, read: fakeRead(calls), progress: (message, fields) => statuses.push(fields),
        previous: async id => checkpoint.get(id), saveRoom: async row => checkpoint.set(row.summary.场次ID, row) });
    const actual = await run();
    assert.equal(calls.filter(([k]) => k === 'live_room_detail_v2').length, 3);
    assert.equal(calls.filter(([k]) => k === 'core_data').length, 3);
    assert.equal(calls.filter(([k]) => k === 'product_list_after_live').length, 8);
    assert.deepEqual(actual, [parseRoom(shop, sample())]);
    assert.equal(statuses.at(-1).products, 3);
    assert.equal(statuses.at(-1).sessions, 1);
    assert.deepEqual(await run(), actual);
    assert.equal(calls.filter(([k]) => k === 'live_base_info').length, 1);
});

test('罗盘返回错误店铺、断页或不完整的商品页均不保存该场', async () => {
    const missing = sample();
    missing.products[1].data_result.length = 0;
    const wrong = sample();
    wrong.room.author.nick_name = '另一家店';
    for (const data of [wrong, missing]) {
        await assert.rejects(collectReports({ shop, days, read: fakeRead([], data), saveRoom: assert.fail }), /自营|账号|商品/);
    }
    await assert.rejects(collectReports({ shop, days, read: async (...args) => {
        const value = await fakeRead([])(...args);
        if (args[1].page_no === '2') value.module_data.shop_live_list_room_detail.compass_general_table_value.page_result.page_no = 1;
        return value;
    } }), /分页/);
});

test('非活动场次保留四项空白，真实零值仍是零，日期以北京时间为准', () => {
    const s = sample();
    s.activity = false;
    for (const part of s.core) {
        part.index_groups[0].list = part.list.filter(item => !coupons.includes(item.index_name));
        part.core_data = part.core_data.filter(item => !coupons.includes(item.index_name));
    }
    s.core[0].core_data[0].value.value = 0;
    const { summary } = parseRoom(shop, s);
    assert.equal(summary.消费券引导支付金额, null);
    assert.equal(summary.消费券引导支付占比, null);
    assert.equal(summary.消费券补贴金额, null);
    assert.equal(summary.消费券使用量, null);
    assert.equal(summary.平均在线人数, 0);
    assert.equal(day(summary.下播时间), '2026-11-03');
});

test('同一自然日重复分页或缺失开播状态时不能漏场后报告成功', async () => {
    for (const status of [4, undefined]) {
        const read = async (...args) => {
            const result = await fakeRead([])(...args);
            const table = result.module_data?.shop_live_list_room_detail?.compass_general_table_value;
            if (table && args[1].page_no === '2') {
                const room = table.data[0].cell_info.room.room;
                room.live_status = status;
                if (status === 4) room.live_room_id = sample().room.live_room_id;
            }
            return result;
        };
        await assert.rejects(collectReports({ shop, days, read }), /分页|状态|重复/);
    }
});

test('遇到滑块后等待用户并复核页面，仅重试同一项，切店时拒绝请求', async () => {
    const progress = [], calls = [];
    let captcha = false;
    const page = {
        isClosed: () => false, bringToFront: async () => {},
        locator: () => ({ first() { return this; }, isVisible: async () => { const current = captcha; captcha = false; return current; } }),
        evaluate: async (_, query) => {
            calls.push(query);
            if (calls.length === 1) { captcha = true; return { verification: true }; }
            if (calls.length === 2) return { status: 200, st: 0, data: { done: true } };
            return { wrongShop: true };
        }
    };
    const read = reader({ page, shop, interval: 0, progress: (message, patch) => progress.push(patch) });
    const path = '/compass_api/shop/live/live_overview/author_list_v2';
    assert.deepEqual(await read(path, { account_type: '1' }), { done: true });
    assert.deepEqual(calls[0], calls[1]);
    assert.ok(progress.some(patch => patch.waitingForVerification));
    assert.equal(progress.at(-1).waitingForVerification, false);
    await assert.rejects(read(path, {}), /店铺/);
});
