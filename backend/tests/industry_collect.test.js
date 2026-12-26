const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const { setTimeout: delay } = require('node:timers/promises');
const { ReportError } = require('../src/collector/qianchuan-browser/network');
const { collectRanking: collectWithDefaults, matchesRank } = require('../src/collector/industry/collect');
const { account, other, collectRanking } = require('./industry_fixture');
const { rankTarget } = require('../src/collector/industry/report');

const origin = 'https://compass.jinritemai.com';
const accountUrl = origin + '/ecomauth/loginv1/get_account_info';
const now = Date.parse('2026-12-11T16:10:00Z');
const product = rankTarget({ kind: 'product', period: '实时' }, now);
const merchant = rankTarget({ kind: 'merchant', period: '近7天' }, now);
const productQuery = {
    category_id: '1000000957,1000000961', industry_id: '16', page_size: '10', page_no: '1',
    date_type: '1', activity_id: '', begin_date: '2026/12/12 00:00:00', end_date: '2026/12/12 00:00:00',
    brand_type: '-1', rank_data_type: '1', price_bin: '不限', sort_field: 'pay_amt',
    is_asc: 'false', search_info: '', top_myshop: 'false', token: 'PRIVATE'
};
const merchantQuery = {
    category_id: '1000000961', industry_id: '16', page_size: '20', page_no: '1',
    date_type: '21', activity_id: '', begin_date: '2026/12/05 00:00:00', end_date: '2026/12/11 00:00:00',
    brand_type: '0', rank_type: '0', content_type: '0', is_activity: 'false', pay_amt_lower: '-1', pay_amt_upper: '-1'
};
const productUrl = origin + '/compass_api/shop/mall/product_rank/product_card_hot_v2?';
const merchantUrl = origin + '/compass_api/shop/mall/market/shop_rank?';
const safeError = error => error instanceof ReportError && !error.message.includes('PRIVATE');

test('总榜与直播榜使用不同接口，搜索榜额外匹配来源，不能用商品卡榜代替', () => {
    const { top_myshop, is_asc, sort_field, rank_data_type, ...params } = productQuery;
    for (const [board, path] of [
        ['总榜', 'product/product_rank/market_hot_sale'],
        ['直播榜', 'product/product_rank/live_product'],
        ['搜索榜', 'mall/product_rank/search']
    ]) {
        const target = { ...product, board };
        const filters = board === '搜索榜' ? { content_type: '0', source_biz_type: '1' } : { rank_data_type };
        const url = new URL(origin + '/compass_api/shop/' + path + '?' + new URLSearchParams({ ...params, ...filters }));
        assert.ok(matchesRank(url, target, 1));
        assert.equal(matchesRank(url, target, 2), false);
        assert.equal(matchesRank(url, product, 1), false);
        assert.equal(matchesRank(new URL(productUrl + new URLSearchParams(productQuery)), target, 1), false);
        url.searchParams.delete(Object.keys(filters)[0]);
        assert.equal(matchesRank(url, target, 1), false);
    }
});

function products(page = 1, total = 11) {
    const offset = (page - 1) * 10;
    return { st: 0, data: {
        data_head: [{ index_name: 'pay_cnt', index_display: '订单数' }],
        page_result: { page_no: page, page_size: 10, total },
        card_list: Array.from({ length: Math.min(10, total - offset) }, (_, index) => ({
            rank: offset + index + 1,
            product_info: { name: '鞋', id: String(offset + index + 101) },
            shop_info: { shop_name: '鞋店', shop_id: '123' }
        }))
    } };
}

class CompassPage extends EventEmitter {
    constructor() {
        super();
        this.current = account;
        this.period = '实时';
        this.category = '鞋靴箱包/鞋靴/女鞋';
        this.initScripts = [];
        this.hovered = false;
        this.replays = [];
        this.periods = [];
        this.logins = 0;
        this.open = () => this.request(productUrl + new URLSearchParams(productQuery), products());
        this.read = () => products(2);
    }

    isClosed() { return !!this.closed; }
    mainFrame() { return this; }
    url() { return this.href; }
    async bringToFront() {}
    async addInitScript(fn) { this.initScripts.push(fn.name); }
    async goto(url) {
        this.href = url;
        this.logins++;
        this.request(accountUrl, { st: 0, data: this.current });
    }

    request(url, body, status = 200) {
        this.emit('request', {
            frame: () => this, method: () => 'GET', url: () => url,
            response: async () => ({ status: () => status, json: async () => body })
        });
    }

    locator(selector, text) {
        return {
            first: () => this.locator(selector, text),
            nth: () => this.locator(selector, text),
            filter: ({ hasText }) => this.locator(selector, hasText),
            getByText: name => this.locator(selector, name),
            innerText: async () => this.category,
            count: async () => 0,
            isVisible: async () => {
                if (selector.startsWith('#captcha_container')) return !!this.verification ||
                    (selector.includes('iframe[src*="captcha"]') && !!this.frameVerification);
                const matches = label => text instanceof RegExp ? text.test(label) : text === label;
                if (selector.includes('dropdown-trigger')) return matches('商品卡') || matches(this.current.account_name);
                if (selector.includes('tab-active')) return matches(this.period) || matches(this.board);
                return true;
            },
            scrollIntoViewIfNeeded: async () => {},
            evaluate: async () => this.onPoint?.(text),
            hover: async () => { this.hovered = true; },
            click: async () => {
                if (text === '商品榜单' || text === '商家榜单') {
                    this.board = text === '商品榜单' ? '商品卡榜' : '总榜';
                    this.href = origin + '/shop/chance/merchandise-' + (text === '商品榜单' ? 'product' : 'shop') + '-rank';
                    this.open();
                } else if (text === '女鞋') {
                    this.category = '鞋靴箱包 / 鞋靴 / 女鞋';
                    this.selected?.();
                } else if (selector.includes('tabs-tab')) {
                    this.period = text;
                    this.periods.push(text);
                    this.switchPeriod?.(text);
                }
            }
        };
    }

    async evaluate(fn, arg) {
        const fetch = async (value, options) => {
            this.replays.push({ url: new URL(value), options });
            const url = new URL(value);
            return { status: this.httpStatus?.(url) ?? 200, json: async () => this.read(url) };
        };
        const run = vm.runInNewContext('(' + fn + ')', { URL, location: new URL(this.href), fetch, AbortSignal });
        return run(arg);
    }
}

test('内置罗盘等待用户登录后继续，拒绝同一授权范围内的其他店铺', async () => {
    const page = new CompassPage();
    page.goto = async () => {
        page.href = 'https://fxg.jinritemai.com/login';
    };
    const notices = [];
    const result = await collectRanking({ page, target: product, expectedShop: account.account_name,
        signal: AbortSignal.timeout(2500), progress(message, waiting, target) {
            if (waiting === undefined) return;
            notices.push(waiting);
            if (!waiting) return;
            assert.match(message, /登录/);
            assert.equal(target, page);
            page.href = origin + '/shop';
            page.request(accountUrl, { st: 0, data: account });
        } });
    assert.deepEqual(notices, [true, false]);
    assert.equal(result.shop, account.account_name);
    const foreign = new CompassPage();
    foreign.current = other;
    await assert.rejects(collectRanking({ page: foreign, target: product, expectedShop: account.account_name }), /店铺/);
    assert.equal(foreign.board, undefined);
});

test('内置罗盘登录期间并发的未登录响应不遮蔽随后通过核验的店铺', async () => {
    const page = new CompassPage();
    page.goto = async href => {
        page.href = href;
        page.request(accountUrl, delay(30, { st: 401 }));
        page.request(accountUrl, { st: 0, data: account });
    };
    const result = await collectRanking({ page, target: product, expectedShop: account.account_name,
        signal: AbortSignal.timeout(1500) });
    assert.equal(result.shop, account.account_name);
});

test('指针移向商品卡菜单时停止采集，不再悬停或打开榜单', async () => {
    const page = new CompassPage();
    const controller = new AbortController();
    page.onPoint = () => controller.abort();
    await assert.rejects(collectRanking({ page, target: product, signal: controller.signal }), { name: 'AbortError' });
    assert.equal(page.hovered, false);
    assert.equal(page.board, undefined);
    assert.equal(page.listenerCount('request'), 0);
});

test('指针移向商品榜单时出现验证，人工完成前不点击榜单', async () => {
    const page = new CompassPage();
    const boardsAtPrompt = [];
    page.onPoint = name => {
        if (name === '商品榜单' && page.logins === 1) page.verification = true;
    };
    const result = await collectRanking({ page, target: product, progress(message, waiting) {
        if (!waiting) return;
        boardsAtPrompt.push(page.board);
        page.verification = false;
    } });
    assert.deepEqual(boardsAtPrompt, [undefined]);
    assert.equal(page.logins, 2);
    assert.equal(result.rows.length, 11);
});

test('商品榜忽略错误类目、来源、筛选与页码，依照真实请求读取至第 200 名', async () => {
    const page = new CompassPage();
    page.category = '鞋靴箱包';
    page.open = () => {
        for (const patch of [
            { category_id: '1000000957,1000000961,123' }, { page_no: '2' }, { page_size: '20' },
            { date_type: '20' }, { begin_date: '2026/12/11 00:00:00' }, { sort_field: 'other' },
            { is_asc: 'true' }, { price_bin: '0,50' }, { search_info: 'other' }, { top_myshop: 'true' }
        ]) page.request(productUrl + new URLSearchParams({ ...productQuery, ...patch }), { st: 1 });
        const url = productUrl + new URLSearchParams(productQuery);
        page.request(url + '&page_no=1', { st: 1 });
        page.request(url.replace(origin, 'https://example.com'), { st: 1 });
        page.request(url.replace('hot_v2', 'other'), { st: 1 });
    };
    page.selected = () => page.request(productUrl + new URLSearchParams(productQuery), products(1, 200));
    page.read = url => products(Number(url.searchParams.get('page_no')), 200);
    const messages = [];
    const result = await collectRanking({ page, target: product, progress: text => messages.push(text) });
    assert.equal(result.shop, 'chikoku鞋类旗舰店');
    assert.equal(result.rows.length, 200);
    assert.deepEqual(result.rows.at(-1), { label: '200', values: ['鞋', '300', '鞋店', '123', '', '', ''] });
    assert.equal(page.replays.length, 19);
    assert.equal(page.replays.at(-1).url.href, productUrl + new URLSearchParams({ ...productQuery, page_no: '20' }));
    assert.equal(page.replays[0].options.redirect, 'error');
    assert.equal(page.replays[0].options.credentials, 'same-origin');
    assert.match(messages.at(-1), /200/);
    assert.doesNotMatch(JSON.stringify({ result, messages }), /PRIVATE/);
    assert.equal(page.listenerCount('request'), 0);
});

function merchants(pageNo, count) {
    const data = Array.from({ length: count }, (_, index) => {
        const rank = (pageNo - 1) * 20 + index + 1;
        return { cell_info: {
            is_self: { value: { value: 0 } },
            rank: { index_values: { value: { value: rank } } },
            shop: { shop: { shop_id: String(rank), shop_name: '店铺' + rank } }
        } };
    });
    const table = { data, page_result: { page_no: pageNo, page_size: 20, total: 21 } };
    return { st: 0, data: { module_data: { search_shop_rank: { compass_general_table_value: table } } } };
}

const rangeUrl = origin + '/compass_api/config_center/data_range_v2?path=/shop/chance/merchandise-shop-rank&data_type=market_shop_rank_abnormal_gmv';
const nextDay = Date.parse('2026-12-12T17:05:00Z');

test('罗盘最新日期为 11 日时，13 日凌晨商家榜按已发布日重放近1天、近30天，近7天直接用首页', async () => {
    for (const [period, first] of [['近1天', '2026/12/11'], ['近7天', '2026/12/05'], ['近30天', '2026/11/12']]) {
        const page = new CompassPage();
        const target = rankTarget({ kind: 'merchant', period }, nextDay);
        assert.equal(target.to, '2026-12-12');
        page.period = '近7天';
        page.open = () => {
            page.request(rangeUrl, { st: 0, data: { max_date: 1796918400 } });
            page.request(merchantUrl + new URLSearchParams(merchantQuery), merchants(1, 20));
        };
        page.read = url => {
            if (url.searchParams.get('end_date') !== '2026/12/11 00:00:00') return { st: 100008 };
            const n = Number(url.searchParams.get('page_no'));
            return merchants(n, n === 1 ? 20 : 1);
        };
        let range;
        const data = await collectRanking({ page, target, onRange: value => { range = value; } });
        assert.deepEqual(range, { from: first.replaceAll('/', '-'), to: '2026-12-11' });
        assert.equal(data.rows.length, 21);
        assert.deepEqual(page.periods, []);
        assert.deepEqual(page.replays.map(({ url }) => url.searchParams.get('page_no')), period === '近7天' ? ['2'] : ['1', '2']);
        for (const { url } of page.replays) {
            assert.equal(url.searchParams.get('begin_date'), first + ' 00:00:00');
            assert.equal(url.searchParams.get('date_type'), target.dateType);
        }
    }
});

test('其他页面、错误数据类型和过期缓存不能更改统计区间', async () => {
    const page = new CompassPage();
    const target = rankTarget({ kind: 'merchant', period: '近1天' }, nextDay);
    page.period = '近7天';
    page.open = () => {
        for (const url of [rangeUrl.replace('shop-rank', 'product-rank'), rangeUrl.replace('abnormal_gmv', 'other')]) {
            page.request(url, { st: 0, data: { max_date: 1796918400 } });
        }
        page.request(merchantUrl + new URLSearchParams({
            ...merchantQuery, begin_date: '2025/12/05 00:00:00', end_date: '2025/12/11 00:00:00'
        }), merchants(1, 20));
    };
    page.read = url => merchants(Number(url.searchParams.get('page_no')), url.searchParams.get('page_no') === '1' ? 20 : 1);
    await collectRanking({ page, target });
    assert.equal(page.replays[0].url.searchParams.get('end_date'), '2026/12/12 00:00:00');
});

test('商家总榜只接受经营载体不限和不限金额请求，按每页 20 条取尾页', async () => {
    const page = new CompassPage();
    page.open = () => {
        for (const patch of [{ content_type: '2' }, { pay_amt_lower: '100' }, { rank_type: '1' }]) {
            page.request(merchantUrl + new URLSearchParams({ ...merchantQuery, ...patch }), { st: 1 });
        }
    };
    page.switchPeriod = () => page.request(merchantUrl + new URLSearchParams(merchantQuery), merchants(1, 20));
    page.read = () => merchants(2, 1);
    const result = await collectRanking({ page, target: merchant });
    assert.deepEqual(page.periods, ['近7天']);
    assert.equal(page.replays[0].url.href, merchantUrl + new URLSearchParams({ ...merchantQuery, page_no: '2' }));
    assert.equal(result.rows.length, 21);
    assert.equal(result.rows.at(-1).values[0], '店铺21');
});

test('商家榜商品卡首屏只能做模板，重放不限的首页和后续页，保留已发布区间和指标', async () => {
    for (const period of ['近7天', '近1天']) {
        const page = new CompassPage();
        const target = rankTarget({ kind: 'merchant', period }, nextDay);
        const card = new URL(merchantUrl + new URLSearchParams({ ...merchantQuery, content_type: '3', index_selected: 'pay_amt' }));
        assert.equal(matchesRank(card, target, 1), false);
        page.period = '近7天';
        page.open = () => page.request(card.href, { st: 0, data: { unselected: true } });
        page.read = url => {
            const n = Number(url.searchParams.get('page_no'));
            return merchants(n, n === 1 ? 20 : 1);
        };
        const result = await collectRanking({ page, target, signal: AbortSignal.timeout(3500) });
        assert.equal(result.rows.length, 21);
        assert.deepEqual(page.periods, []);
        assert.deepEqual(page.replays.map(({ url }) => url.searchParams.get('page_no')), ['1', '2']);
        for (const { url } of page.replays) {
            assert.equal(url.searchParams.get('content_type'), '0');
            assert.equal(url.searchParams.get('date_type'), period === '近7天' ? '21' : '20');
            assert.equal(url.searchParams.get('end_date'), '2026/12/11 00:00:00');
            assert.equal(url.searchParams.get('index_selected'), 'pay_amt');
        }
    }
});

test('商品卡加载失败仍可用模板取最新近1天，不消耗不限榜的重试次数', async () => {
    const target = rankTarget({ kind: 'merchant', period: '近1天' }, nextDay);
    const page = new CompassPage();
    page.period = '近7天';
    page.open = () => {
        page.request(rangeUrl, { st: 0, data: { max_date: 1796918400 } });
        page.request(merchantUrl + new URLSearchParams({ ...merchantQuery, content_type: '3' }), { st: 1 });
    };
    page.read = url => {
        const n = Number(url.searchParams.get('page_no'));
        return merchants(n, n === 1 ? 20 : 1);
    };
    const messages = [];
    const result = await collectRanking({ page, target, progress: line => messages.push(line) });
    assert.equal(result.rows.length, 21);
    assert.equal(messages.some(line => line.includes('重试')), false);
    assert.deepEqual(page.replays.map(({ url }) => url.searchParams.get('page_no')), ['1', '2']);
    for (const { url } of page.replays) {
        assert.equal(url.searchParams.get('date_type'), '20');
        assert.equal(url.searchParams.get('content_type'), '0');
        assert.equal(url.searchParams.get('begin_date'), '2026/12/11 00:00:00');
        assert.equal(url.searchParams.get('end_date'), '2026/12/11 00:00:00');
    }
});

test('昨日榜未发布时用已确认的最新日期重新请求，旧日期的错误不阻止采集', async () => {
    const page = new CompassPage();
    const target = rankTarget({ kind: 'merchant', period: '近1天' }, nextDay);
    page.period = '近1天';
    page.open = () => {
        page.request(rangeUrl, { st: 0, data: { max_date: 1796918400 } });
        page.request(merchantUrl + new URLSearchParams({
            ...merchantQuery, date_type: '20', begin_date: '2026/12/12 00:00:00', end_date: '2026/12/12 00:00:00'
        }), { st: 100008 });
    };
    page.read = url => {
        const n = Number(url.searchParams.get('page_no'));
        return merchants(n, n === 1 ? 20 : 1);
    };
    const result = await collectRanking({ page, target });
    assert.equal(result.rows.length, 21);
    assert.equal(page.replays[0].url.searchParams.get('end_date'), '2026/12/11 00:00:00');
});

test('同一接口先返回商品卡再返回不限，直接用不限首屏，不混用另一载体的响应', async () => {
    const page = new CompassPage();
    page.period = '近7天';
    page.open = () => {
        page.request(merchantUrl + new URLSearchParams({ ...merchantQuery, content_type: '3' }), { st: 0, data: {} });
        page.request(merchantUrl + new URLSearchParams(merchantQuery), merchants(1, 20));
    };
    page.read = () => merchants(2, 1);
    const result = await collectRanking({ page, target: merchant });
    assert.equal(result.rows.length, 21);
    assert.equal(page.replays.length, 1);
    assert.equal(page.replays[0].url.searchParams.get('content_type'), '0');
});

test('首屏未发请求才切换备用周期，只用模板重取目标日期', async t => {
    let clock = now;
    t.mock.method(Date, 'now', () => (clock += 1000));
    const page = new CompassPage();
    page.open = () => {};
    page.switchPeriod = () => {
        const alternate = { ...productQuery, date_type: '20', begin_date: '2026/12/11 00:00:00', end_date: '2026/12/11 00:00:00' };
        page.request(productUrl + new URLSearchParams(alternate), products(1, 3));
    };
    page.read = () => products(1, 1);
    const result = await collectRanking({ page, target: product });
    assert.deepEqual(page.periods, ['近1天']);
    assert.equal(page.replays[0].url.href, productUrl + new URLSearchParams(productQuery));
    assert.equal(result.rows.length, 1);
});

test('商家近1天连续未监听到请求，只在当前页面来回切换时间重试三次', async t => {
    let clock = now;
    t.mock.method(Date, 'now', () => (clock += 3000));
    const page = new CompassPage();
    const target = rankTarget({ kind: 'merchant', period: '近1天' }, now);
    page.period = '近1天';
    page.open = () => {};
    await assert.rejects(collectRanking({ page, target, signal: AbortSignal.timeout(7500) }), /第 1 页.*3 次/);
    assert.deepEqual(page.periods, ['近7天', '近1天', '近7天']);
    assert.equal(page.logins, 1);
    assert.equal(page.replays.length, 0);
});

test('进入页面时已有同榜近7天请求，直接重放实时首页和后续页，不点击周期', async () => {
    const page = new CompassPage();
    page.period = '近7天';
    const params = {
        ...productQuery, begin_date: '2026/12/04 00:00:00', end_date: '2026/12/10 00:00:00', date_type: '21'
    };
    page.open = () => {
        page.request(productUrl + new URLSearchParams({ ...params, category_id: '1000000957' }), products(1, 1));
        page.request(productUrl + new URLSearchParams(params), products(1, 1));
    };
    page.read = url => products(Number(url.searchParams.get('page_no')));
    const result = await collectRanking({ page, target: product, signal: AbortSignal.timeout(3500) });
    assert.deepEqual(page.periods, []);
    assert.equal(result.rows.length, 11);
    assert.deepEqual(page.replays.map(({ url }) => Object.fromEntries(url.searchParams)),
        [productQuery, { ...productQuery, page_no: '2' }]);
});

test('站点更新滞后时允许用同榜昨日模板重放，绝不直接保存过时的首屏', async () => {
    const page = new CompassPage();
    const old = { ...productQuery, begin_date: '2026/12/11 00:00:00', end_date: '2026/12/11 00:00:00' };
    page.open = () => page.request(productUrl + new URLSearchParams(old), products(1, 1));
    page.read = () => products(1, 2);
    const result = await collectRanking({ page, target: product, signal: AbortSignal.timeout(3500) });
    assert.deepEqual(page.periods, []);
    assert.equal(result.rows.length, 2);
    assert.deepEqual(Object.fromEntries(page.replays[0].url.searchParams), productQuery);
});

test('首屏匹配的请求已发出，慢响应和无权限均不启用备用周期', async t => {
    let clock = now;
    t.mock.method(Date, 'now', () => (clock += 3000));
    const page = new CompassPage();
    const url = productUrl + new URLSearchParams(productQuery);
    page.open = () => page.request(url, new Promise(resolve => setTimeout(() => resolve(products(1, 1)), 230)));
    const result = await collectRanking({ page, target: product });
    assert.equal(result.rows.length, 1);
    for (const [body, status] of [[{ st: 100008, msg: 'PRIVATE' }, 200], [products(), 403]]) {
        page.open = () => page.request(url, body, status);
        await assert.rejects(collectRanking({ page, target: product }), safeError);
    }
    assert.deepEqual(page.periods, []);
    assert.deepEqual(page.replays, []);
    assert.equal(page.listenerCount('request'), 0);
});

test('商家榜首屏加载失败后只重试当前页，第三次成功时继续翻页，不重新登录', async () => {
    const page = new CompassPage();
    const url = merchantUrl + new URLSearchParams(merchantQuery);
    page.period = '近7天';
    page.open = () => page.request(url, { st: 1, msg: 'PRIVATE' });
    page.httpStatus = () => page.replays.length === 1 ? 503 : 200;
    page.read = query => {
        if (page.replays.length === 2) throw new Error('PRIVATE');
        const n = Number(query.searchParams.get('page_no'));
        return merchants(n, n === 1 ? 20 : 1);
    };
    const messages = [];
    const result = await collectRanking({ page, target: merchant, progress: text => messages.push(text) });
    assert.equal(result.rows.length, 21);
    assert.equal(page.logins, 1);
    assert.deepEqual(page.periods, []);
    assert.deepEqual(page.replays.map(entry => entry.url.href), [url, url, url, url.replace('page_no=1', 'page_no=2')]);
    assert.deepEqual(messages.filter(text => text.includes('重试')).map(text => text.match(/\d\/3/)[0]), ['1/3', '2/3', '3/3']);
    assert.doesNotMatch(JSON.stringify(messages), /PRIVATE/);
});

test('商品榜第 2 页持续失败最多重试三次，保留页码，不重采第一页', async () => {
    const page = new CompassPage();
    page.httpStatus = () => 502;
    await assert.rejects(collectRanking({ page, target: product }), /第 2 页.*3 次/);
    assert.equal(page.logins, 1);
    assert.equal(page.replays.length, 4);
    assert.ok(page.replays.every(({ url }) => url.searchParams.get('page_no') === '2'));
    assert.equal(page.listenerCount('request'), 0);
});

test('同筛选首屏第二次响应成功时优先采用它的参数，迟到的失败不覆盖成功', async () => {
    for (const first of [Promise.resolve({ st: 1 }), delay(500, { st: 1 })]) {
        const page = new CompassPage();
        const url = productUrl + new URLSearchParams(productQuery);
        page.open = () => {
            page.request(url, first);
            setTimeout(() => page.request(url + '&sample=second', products()), 80);
        };
        const result = await collectRanking({ page, target: product });
        assert.equal(result.rows.length, 11);
        assert.equal(page.replays.length, 1);
        assert.equal(page.replays[0].url.searchParams.get('sample'), 'second');
    }
});

test('同筛选后发请求先失败时等待另一条在途的成功响应', async () => {
    const page = new CompassPage();
    const url = productUrl + new URLSearchParams(productQuery);
    page.open = () => {
        page.request(url, delay(1100, products(1, 1)));
        page.request(url + '&sample=second', null, 503);
    };
    page.read = () => products(1, 1);
    const result = await collectRanking({ page, target: product });
    assert.equal(result.rows.length, 1);
    assert.equal(page.replays.length, 0);
});

test('重试等待时停止立即中断，不再产生请求', async () => {
    const page = new CompassPage();
    const controller = new AbortController();
    page.open = () => page.request(productUrl + new URLSearchParams(productQuery), null, 500);
    const task = collectRanking({ page, target: product, signal: controller.signal, progress(text) {
        if (text.includes('重试')) controller.abort();
    } });
    await assert.rejects(task, { name: 'AbortError' });
    assert.equal(page.replays.length, 0);
    assert.equal(page.listenerCount('request'), 0);
});
test('店名和账户 ID 必须匹配授权店铺，页面出错不透出动态参数', async () => {
    const page = new CompassPage();
    await assert.rejects(collectWithDefaults({ page, target: product }), safeError);
    for (const current of [{ ...account, account_id: other.account_id }, { ...account, account_name: 'PRIVATE' },
        { ...account, account_id: Number(account.account_id) }]) {
        page.current = current;
        await assert.rejects(collectRanking({ page, target: product }), safeError);
    }
    assert.equal(page.href, origin + '/shop');
    page.current = account;
    page.read = () => { throw new Error('https://PRIVATE'); };
    await assert.rejects(collectRanking({ page, target: product }), safeError);
});

test('翻页途中店铺、类目、周期、表头、总数变化，重复 ID 或缺页均丢弃', async () => {
    for (const change of [
        page => { page.current = other; },
        page => { page.category = '鞋靴箱包 / 鞋靴 / 男鞋'; },
        page => { page.period = '近30天'; },
        page => { page.href = 'https://example.com/shop/chance/merchandise-product-rank'; },
        (_, data) => { data.data_head[0].index_display = '成交单'; },
        (_, data) => Object.assign(data, products(2, 12).data),
        (_, data) => { data.card_list[0].product_info.id = '101'; },
        (_, data) => { data.card_list = []; }
    ]) {
        const page = new CompassPage();
        page.read = () => {
            const body = products(2);
            change(page, body.data);
            return body;
        };
        await assert.rejects(collectRanking({ page, target: product }), safeError);
    }
});

test('翻页中页面重新查询账户，页头店名未变也必须核对新返回的账户 ID', async () => {
    const page = new CompassPage();
    page.read = () => {
        const switched = { ...account, account_id: other.account_id };
        page.request(accountUrl, { st: 0, data: switched });
        return products(2);
    };
    await assert.rejects(collectRanking({ page, target: product }), safeError);
    assert.equal(page.listenerCount('request'), 0);
});

test('首次登录时并发的账户响应不能被忽略', async () => {
    const page = new CompassPage();
    page.goto = async url => {
        page.href = url;
        page.request(accountUrl, delay(50, { st: 0, data: account }));
        page.request(accountUrl, { st: 0, data: other });
    };
    await assert.rejects(collectRanking({ page, target: product }), safeError);
    assert.equal(page.listenerCount('request'), 0);
});

test('末页等待全部已发出的账户请求，拒绝迟到的错误身份、接口错误和解析失败', async () => {
    for (const response of [
        () => delay(80, { st: 0, data: { ...account, account_id: other.account_id } }),
        () => delay(80, { st: 1, msg: 'PRIVATE' }),
        () => delay(80).then(() => { throw new Error('PRIVATE'); })
    ]) {
        const page = new CompassPage();
        page.read = () => {
            page.request(accountUrl, response());
            page.request(accountUrl, delay(10, { st: 0, data: account }));
            return products(2);
        };
        await assert.rejects(collectRanking({ page, target: product }), safeError);
        assert.equal(page.listenerCount('request'), 0);
    }
});

test('迟到的账户核对正确时仍可返回完整结果', async () => {
    const page = new CompassPage();
    let received = false;
    page.read = () => {
        page.request(accountUrl, delay(80).then(() => {
            received = true;
            return { st: 0, data: account };
        }));
        return products(2);
    };
    const result = await collectRanking({ page, target: product });
    assert.equal(received, true);
    assert.equal(result.rows.length, 11);
});

test('末页等待账户核对时页头切店也不返回结果', async () => {
    const page = new CompassPage();
    page.read = () => {
        page.request(accountUrl, delay(50).then(() => {
            page.current = other;
            return { st: 0, data: account };
        }));
        return products(2);
    };
    await assert.rejects(collectRanking({ page, target: product }), safeError);
});

test('账户复核无响应时有等待上限且可停止', async t => {
    for (const stop of [true, false]) {
        const page = new CompassPage();
        const controller = new AbortController();
        page.read = () => {
            page.request(accountUrl, new Promise(() => {}));
            if (stop) setTimeout(() => controller.abort(), 30);
            else {
                let clock = now;
                t.mock.method(Date, 'now', () => (clock += 60000));
            }
            return products(2);
        };
        await assert.rejects(collectRanking({ page, target: product, signal: controller.signal }),
            stop ? { name: 'AbortError' } : safeError);
        assert.equal(page.listenerCount('request'), 0);
    }
});

test('商品指标显示名相同但字段从订单量变为金额时拒绝合并', async () => {
    const page = new CompassPage();
    page.read = () => {
        const body = products(2);
        body.data.data_head[0].index_name = 'pay_amt';
        return body;
    };
    await assert.rejects(collectRanking({ page, target: product }), safeError);
});

test('首屏或翻页失败后延迟出现验证，人工完成后原周期重试', async () => {
    for (const first of [true, false]) {
        const page = new CompassPage();
        function challenge() {
            setTimeout(() => { page.verification = true; }, 60);
            return { st: 1, msg: 'PRIVATE' };
        }
        if (first) {
            page.open = () => page.request(productUrl + new URLSearchParams(productQuery),
                page.logins === 1 ? challenge() : products());
        } else page.read = () => page.replays.length === 1 ? challenge() : products(2);
        let prompts = 0;
        const result = await collectRanking({ page, target: product, progress(message) {
            if (message.includes('验证')) {
                prompts++;
                page.verification = false;
            }
        } });
        assert.equal(prompts, 1);
        assert.equal(result.rows.length, 11);
        assert.deepEqual(page.periods, []);
        assert.equal(page.logins, first ? 2 : 1);
    }
});

test('失败后确认是否出现验证的短暂等待也能中止', async () => {
    const page = new CompassPage();
    const controller = new AbortController();
    page.read = () => {
        setTimeout(() => controller.abort(), 30);
        return { st: 1 };
    };
    await assert.rejects(collectRanking({ page, target: product, signal: controller.signal }), { name: 'AbortError' });
    assert.equal(page.listenerCount('request'), 0);
});

test('人工验证结束后复核页面，再取当前页，不重复首屏', async () => {
    const page = new CompassPage();
    page.read = () => {
        if (page.replays.length > 1) return products(2);
        page.verification = true;
        return { st: 1 };
    };
    const messages = [];
    const changes = [];
    const result = await collectRanking({ page, target: product, progress(message, waiting) {
        messages.push(message);
        if (waiting !== undefined) changes.push(waiting);
        if (message.includes('验证')) page.verification = false;
    } });
    assert.equal(result.rows.length, 11);
    assert.ok(messages.some(message => /滑块验证码.*Chrome/.test(message)));
    assert.deepEqual(changes, [true, false]);
    assert.equal(page.logins, 1);
    assert.deepEqual(page.initScripts.sort(), ['installPointer', 'watchNoticeOverlays']);
    assert.equal(page.replays.length, 2);
});

test('仅有可见的验证码 iframe 时，提示人工处理并等待，期间不请求榜单', async () => {
    const page = new CompassPage();
    page.frameVerification = true;
    const changes = [];
    const result = await collectRanking({ page, target: product, progress(message, waiting) {
        if (waiting !== undefined) changes.push(waiting);
        if (waiting) {
            assert.equal(page.logins, 0);
            assert.match(message, /滑块验证码/);
            page.frameVerification = false;
        }
    } });
    assert.equal(result.rows.length, 11);
    assert.deepEqual(changes, [true, false]);
});

test('等待验证时允许停止和断连，清理请求监听，不再补取', async () => {
    for (const abort of [true, false]) {
        const page = new CompassPage();
        const controller = new AbortController();
        page.open = () => { page.verification = true; };
        const result = collectRanking({ page, target: product, signal: controller.signal, progress(message) {
            if (message.includes('验证')) {
                if (abort) controller.abort();
                else page.closed = true;
            }
        } });
        await assert.rejects(result, abort ? { name: 'AbortError' } : safeError);
        assert.equal(page.listenerCount('request'), 0);
        assert.deepEqual(page.replays, []);
    }
});
