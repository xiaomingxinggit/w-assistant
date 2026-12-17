const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const vm = require('node:vm');
const { collectPerformance } = require('../src/collector/qianchuan-browser/live');

const origin = 'https://qianchuan.jinritemai.com';
const account = '1234567890123456';
const shop = 'chikoku女鞋旗舰店';
const alias = shop + '-6';
const date = '2026-06-01';
const start = Date.parse('2026-06-05T00:00:00Z');
const plan = '779001';
const detailUrl = origin + '/uni-prom/detail?aavid=' + account + '&adId=' + plan;
const metrics = (cost = '1,002.50', gmv = '2000', rate = '5.00%') => ({
    stat_cost_for_overall_roi2: { ValueStr: cost },
    stat_cost_for_roi2: { ValueStr: '9' },
    total_pay_order_gmv_include_coupon_for_roi2: { ValueStr: gmv },
    total_refund_order_gmv_for_roi2_1h_rate: { ValueStr: rate }
});
const row = (stamp, values = metrics()) => ({
    Dimensions: { stat_time_hour: { ValueStr: stamp } }, Metrics: values
});
const stats = (rows, extra) => ({
    status_code: 0, data: { StatsData: { TotalCount: rows.length, Rows: rows, ...extra } }
});
const element = (textContent, props) => ({
    textContent, isConnected: true, getClientRects: () => [1], scrollIntoView() {},
    getAttribute: () => null, querySelectorAll: () => [], ...props
});

function fixture(t, options = {}) {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
    const controller = new AbortController();
    const triggers = [], replays = [], messages = [], actions = [];
    let liveSelected = false, calendarOpen = false, challenge = false;
    const tabList = { querySelectorAll: () => tabs };
    function tab(text, selected) {
        return element(text, {
            getAttribute(name) {
                if (name === 'aria-selected') return String(liveSelected === selected);
                if (name === 'aria-controls') return 'panel';
                return null;
            },
            closest: () => tabList, click() { liveSelected = selected; }
        });
    }
    const tabs = [tab('直播', true), tab('商品', false)];
    const header = {
        querySelectorAll: () => [element('ID: ' + account, { checkVisibility: () => true })]
    };
    const accountTitle = element(alias, { checkVisibility: () => true, closest: () => header });
    const title = element(options.title ?? alias);
    const body = element('');
    const planTitle = element(alias, {
        closest: () => options.link ? { href: options.link } : null,
        click() {
            if (options.unrelated) page.emit('popup', unrelated);
            challenge = Boolean(options.challenge);
            if (options.blank) {
                detail.href = 'about:blank';
                page.emit('popup', detail);
            }
            detail.href = options.detailUrl || detailUrl;
            if (options.blank) detail.emit('framenavigated', detail.mainFrame());
            else if (detail !== page) page.emit('popup', detail);
            options.onDetail?.(detail, native);
        }
    });
    const planRow = element('', { querySelectorAll: () => [planTitle] });
    const panel = element('', {
        getAttribute: key => key === 'role' ? 'tabpanel' : null,
        contains: node => node === body,
        querySelectorAll(selector) {
            if (selector.includes('columnheader')) return (options.headers || ['被投抖音号']).map(text => element(text));
            if (selector === 'tbody tr') return options.duplicates ? [planRow, planRow] : [planRow];
            return [];
        }
    });
    const calendar = element('', { click() { calendarOpen = true; } });
    const shortcuts = ['昨天', '今天'].map(label => element(label, {
        matches: () => true,
        click() {
            calendarOpen = false;
            triggers.push([Date.now() - start, label]);
            if (options.onClick) options.onClick(triggers.length, native, detail);
            else native();
        }
    }));
    const dropdown = element('', { querySelectorAll: () => shortcuts });
    const document = {
        getElementById: id => id === 'panel' ? panel : null,
        querySelectorAll(selector) {
            if (selector.includes('#captcha_container')) return challenge ? [element('', { checkVisibility: () => true })] : [];
            if (selector.includes('.shop-name:not(.gray)')) return [accountTitle];
            if (selector === '[role="tab"]') return tabs;
            if (selector === 'table tbody') return [body];
            if (selector.includes('detailHeader-')) return [title];
            if (selector.includes('picker-dropdown')) return calendarOpen ? [dropdown] : [];
            if (selector.includes('date-range="start"')) return [calendar];
            return [];
        }
    };
    function newPage() {
        const browser = new EventEmitter();
        browser.href = origin + '/?aavid=' + account;
        browser.url = () => browser.href;
        browser.mainFrame = () => browser;
        browser.bringToFront = async () => {};
        browser.isClosed = () => Boolean(browser.closed);
        browser.close = async () => { browser.closed = true; };
        browser.addInitScript = async fn => { (browser.guards ??= []).push(fn.name); };
        browser.goto = async href => {
            assert.equal(href, origin + '/overall-prom?aavid=' + account);
            options.beforeNavigation?.(browser, native);
            browser.href = href;
        };
        const getComputedStyle = () => ({ opacity: '1', display: 'block', visibility: 'visible' });
        const window = { getComputedStyle };
        window[Symbol.for('w-assistant.pointer')] = {
            async move(node) {
                actions.push(node.textContent || 'calendar');
                options.onPoint?.(node, controller);
            },
            press() { actions.push('press'); }
        };
        const sandbox = vm.createContext({
            window, top: window, getComputedStyle, document, URL, AbortSignal, Request, Blob,
            MutationObserver: class { observe() {} },
            HTMLIFrameElement: class { set src(value) { this.address = value; } },
            async fetch(input, init) {
                const request = new Request(input, init);
                const { url } = request;
                const payload = await request.json();
                const day = payload.StartTime.slice(0, 10);
                replays.push({ url, payload });
                const reply = await options.replay?.(day, browser);
                if (reply?.status === 0) throw new Error('no response');
                return { status: reply?.status ?? 200, json: async () => reply?.data ?? stats([row(day + ' 09:00:00')]) };
            }
        });
        browser.evaluate = async (fn, arg) => {
            sandbox.location = new URL(browser.url());
            return vm.runInContext('(' + fn + ')', sandbox)(arg);
        };
        return browser;
    }
    const page = newPage(), detail = options.popup ? newPage() : page;
    const unrelated = options.unrelated && newPage();
    if (unrelated) unrelated.href = 'https://unrelated.example/';
    function native({ query = '&aavid=' + account + '&adId=' + plan, delay = 0, fields = {} } = {}) {
        const url = origin + '/ad/api/data/v1/common/statQuery?reqFrom=compareTrend' + query;
        detail.emit('request', {
            frame: () => detail, method: () => 'POST', url: () => url, headers: () => ({}),
            postDataJSON: () => ({
                StartTime: '2026-06-04 00:00:00', EndTime: '2026-06-04 23:59:59',
                start_time: '2026-06-04', PageParams: { Offset: 0 }, ...fields
            }),
            async response() {
                if (delay) await new Promise(resolve => setTimeout(resolve, delay));
                return { status: () => 200, json: async () => stats([row('2026-06-04 10:00:00')]) };
            }
        });
    }
    async function run() {
        const job = { type: 'performance', startDate: date, endDate: options.endDate ?? date };
        let done = false;
        const pending = collectPerformance({
            page, shop, account, job, signal: controller.signal, progress: message => messages.push(message),
            stageState: options.stageState, attachPage: options.attachPage, log: options.log,
            async verify(current) {
                assert.equal(new URL(current.url()).searchParams.get('aavid'), account);
                assert.equal(current.isClosed(), false);
                if (current === detail && challenge) options.onVerification?.();
                if (current === detail) challenge = false;
            }
        });
        pending.then(() => { done = true; }, () => { done = true; });
        for (let i = 0; i < 350 && !done; i++) {
            await new Promise(setImmediate);
            t.mock.timers.tick(100);
        }
        assert.ok(done, 'collector must settle before the test deadline');
        return pending;
    }
    return { page, detail, unrelated, controller, triggers, replays, messages, actions, run };
}

test('the live tab, plan, calendar and shortcut each receive the pointer before a press', async t => {
    const f = fixture(t, { popup: true });
    await f.run();
    assert.deepEqual(f.actions, ['直播', 'press', alias, 'press', 'calendar', 'press', '昨天', 'press']);
});

test('cancelling while approaching a plan prevents its detail from opening', async t => {
    const f = fixture(t, { onPoint(node, controller) {
        if (node.textContent === alias) controller.abort();
    } });
    await assert.rejects(f.run(), { name: 'AbortError' });
    assert.equal(f.page.url(), origin + '/overall-prom?aavid=' + account);
    assert.equal(f.page.listenerCount('popup'), 0);
});

test('hourly collection retries transient failures once, limits concurrent days to two and returns sorted rows', async t => {
    let active = 0, maxActive = 0;
    const attempts = {};
    const f = fixture(t, {
        popup: true, endDate: '2026-06-03',
        async replay(day) {
            attempts[day] = (attempts[day] ?? 0) + 1;
            maxActive = Math.max(maxActive, ++active);
            await new Promise(resolve => setTimeout(resolve, day === date ? 200 : 100));
            active--;
            if (attempts[day] === 1 && day === date) return { status: 503 };
            if (attempts[day] === 1 && day === '2026-06-02') return { status: 0 };
            if (day === date) return { data: stats([row('21:00'), row('0', metrics('0', 0, '—'))]) };
            if (day === '2026-06-03') return { data: stats([], { Totals: [{ Metrics: metrics(0, 0, '-') }] }) };
        }
    });
    const { performance } = await f.run();
    const { rows } = performance;
    assert.equal(maxActive, 2);
    assert.equal(rows[0].time, '00:00:00');
    assert.deepEqual(performance, { startDate: date, endDate: '2026-06-03', rows: [
        { date, time: '00:00:00', cost: 0, gmv: 0, refundRate1h: 0 },
        { date, time: '21:00:00', cost: 1002.5, gmv: 2000, refundRate1h: 0.05 },
        { date: '2026-06-02', time: '09:00:00', cost: 1002.5, gmv: 2000, refundRate1h: 0.05 }
    ] });
    assert.deepEqual(attempts, { '2026-06-01': 2, '2026-06-02': 2, '2026-06-03': 1 });
    assert.deepEqual(f.replays[0].payload, {
        StartTime: '2026-06-01 00:00:00', EndTime: '2026-06-01 23:59:59',
        start_time: '2026-06-01 00:00:00', PageParams: { Offset: 0 }
    });
    assert.equal(f.detail.isClosed(), true);
    assert.equal(f.page.isClosed(), false);
    assert.equal(f.page.listenerCount('popup') + f.page.listenerCount('request') + f.detail.listenerCount('request'), 0);
    assert.match(f.messages.at(-1), /3\/3/);
});

test('a navigation replacing the detail document retries the title check for the same plan', async t => {
    const f = fixture(t);
    const evaluate = f.page.evaluate;
    let replaced = false;
    f.page.evaluate = async (fn, arg) => {
        if (!replaced && arg?.action === 'title') {
            replaced = true;
            throw new Error('Execution context was destroyed, most likely because of a navigation.');
        }
        return evaluate(fn, arg);
    };
    const result = await f.run();
    assert.ok(replaced);
    assert.equal(result.performance.rows.length, 1);
});

test('a reattached detail page verifies the selected plan without reopening the list', async t => {
    const f = fixture(t, { stageState: { target: { planId: plan } } });
    f.page.href = detailUrl;
    f.page.goto = () => assert.fail('the matching detail is already open');
    assert.equal((await f.run()).performance.rows.length, 1);
});

test('reattaching to another live plan rejects the mismatch before reading the report', async t => {
    const f = fixture(t, { stageState: { target: { planId: plan + '9' } } });
    f.page.href = detailUrl;
    await assert.rejects(f.run(), /直播计划已切换/);
    assert.equal(f.replays.length, 0);
});

test('live plan ambiguity blocks the detail click', async t => {
    const f = fixture(t, { duplicates: true });
    await assert.rejects(f.run(), /多个.*直播计划|直播计划.*多个/);
    assert.equal(f.page.url(), origin + '/overall-prom?aavid=' + account);
    assert.equal(f.page.listenerCount('popup') + f.page.listenerCount('request'), 0);
});

test('an unrelated plan response cannot delay a retry or seed the replay while a matching response is pending', async t => {
    const f = fixture(t, {
        onClick(attempt, native) {
            if (attempt === 1) {
                native({ query: '&adId=779002', delay: 4500 });
                native({ fields: { adId: '779002' }, delay: 5000 });
                native({ fields: { end_time: date }, delay: 5000 });
                native({ query: '&adId=779001&adId=779002', delay: 5000 });
                native({ fields: { Filters: { Conditions: [{ Field: 'ad_id', Values: ['779002'] }] } }, delay: 5000 });
                native({ fields: { Filters: { Conditions: [{ Field: 'advertiser_id', Values: ['42'] }] } }, delay: 5000 });
            } else if (attempt === 2) {
                native({ query: '', delay: 6000 });
            }
        }
    });
    const result = await f.run();
    assert.deepEqual(f.triggers.map(([when, label]) => [when - f.triggers[0][0], label]), [[0, '昨天'], [3000, '今天']]);
    assert.match(f.replays[0].url, /\?reqFrom=compareTrend$/);
    assert.equal(result.performance.rows.length, 1);
    assert.equal(f.page.isClosed(), false);
});

test('a matching native request on entry avoids a calendar click', async t => {
    const f = fixture(t, { onDetail: (_, native) => native({ delay: 5000 }) });
    await f.run();
    assert.equal(f.triggers.length, 0);
    assert.equal(f.replays.length, 1);
});

test('a late initial trend request skips date controls and its template uses the Web range', async t => {
    const f = fixture(t, {
        endDate: '2026-06-02',
        onDetail: (_, native) => setTimeout(() => native({ delay: 1400 }), 500)
    });
    await f.run();
    assert.deepEqual(f.triggers, []);
    assert.deepEqual(f.replays.map(entry => entry.payload.StartTime),
        ['2026-06-01 00:00:00', '2026-06-02 00:00:00']);
});

test('a late response from a previous visit to the same plan cannot become the template', async t => {
    const f = fixture(t, {
        beforeNavigation(page, native) {
            page.href = detailUrl;
            native({ query: '&gfversion=older', delay: 200 });
        }
    });
    await f.run();
    assert.equal(f.triggers.length, 1);
    assert.equal(f.replays.length, 1);
    assert.doesNotMatch(f.replays[0].url, /older/);
});

test('a missing request allows only three retries spaced three seconds apart', async t => {
    const f = fixture(t, { onClick() {} });
    await assert.rejects(f.run(), /请求超时/);
    assert.deepEqual(f.triggers.map(([when, label]) => [when - f.triggers[0][0], label]), [
        [0, '昨天'], [3000, '今天'], [6000, '昨天'], [9000, '今天']
    ]);
    assert.equal(f.replays.length, 0);
});

test('a pending native request times out after 20 seconds without triggering again', async t => {
    const f = fixture(t, { onClick: (_, native) => native({ delay: 23000 }) });
    await assert.rejects(f.run(), /响应超时/);
    assert.equal(f.triggers.length, 1);
    const elapsed = Date.now() - start - f.triggers[0][0];
    assert.ok(elapsed >= 20000 && elapsed <= 20200);
    assert.equal(f.replays.length, 0);
});

test('an account label for a different shop in the detail header blocks querying and closes only the popup', async t => {
    const f = fixture(t, { title: 'chikoku官方旗舰店', popup: true });
    await assert.rejects(f.run(), /直播计划/);
    assert.equal(f.triggers.length, 0);
    assert.equal(f.detail.isClosed(), true);
    assert.equal(f.page.isClosed(), false);
});

test('switching the detail plan during the replay prevents accepting its result', async t => {
    const f = fixture(t, { title: shop, replay(_, detail) { detail.href = detailUrl.replace(plan, '779002'); } });
    await assert.rejects(f.run(), /直播计划已切换/);
    assert.equal(f.replays.length, 1);
});

test('cancelling a pending request releases the popup without another click or replay', async t => {
    const f = fixture(t, {
        popup: true,
        onClick(_, native) {
            native({ delay: 5000 });
            setTimeout(() => f.controller.abort(), 1500);
        }
    });
    await assert.rejects(f.run(), { name: 'AbortError' });
    assert.equal(f.triggers.length, 1);
    assert.equal(f.replays.length, 0);
    assert.equal(f.detail.isClosed(), true);
    assert.equal(f.detail.listenerCount('request'), 0);
});

test('only the detail popup is used and closed when an unrelated tab also opens', async t => {
    const f = fixture(t, { popup: true, unrelated: true });
    const { performance } = await f.run();
    assert.equal(performance.rows.length, 1);
    assert.equal(f.unrelated.isClosed(), false);
    assert.equal(f.unrelated.guards, undefined);
    assert.deepEqual(f.detail.guards, ['guardDispatch', 'watchNoticeOverlays', 'installPointer']);
    assert.equal(f.detail.isClosed(), true);
});

test('直播详情意外关闭时记录关页事件并移除监听', async t => {
    const events = [];
    const f = fixture(t, {
        popup: true,
        log: (event, fields) => events.push({ event, ...fields }),
        async replay(_, detail) {
            await detail.close();
            detail.emit('close');
        }
    });
    await assert.rejects(f.run(), /切换/);
    assert.ok(events.some(row => row.event === 'page_closed' && row.page === 'detail' && row.closing === false));
    assert.equal(f.detail.listenerCount('close') + f.detail.listenerCount('crash'), 0);
});

test('abort closes a popup while the page is still waiting on the day query', async t => {
    let closedDuringQuery;
    const f = fixture(t, {
        popup: true,
        async replay(_, detail) {
            f.controller.abort();
            await new Promise(resolve => setTimeout(resolve, 100));
            closedDuringQuery = detail.isClosed();
        }
    });
    await assert.rejects(f.run(), { name: 'AbortError' });
    assert.equal(closedDuringQuery, true);
    assert.equal(f.replays.length, 1);
});

test('detail must match the plan ID in the selected link', async t => {
    const f = fixture(t, {
        popup: true, link: detailUrl.replace(plan, '779002'),
        attachPage: () => assert.fail('不得在其他计划的弹窗显示采集状态')
    });
    await assert.rejects(f.run(), /直播计划已切换/);
    assert.equal(f.triggers.length, 0);
    assert.equal(f.replays.length, 0);
});

test('a blank popup navigates to a verified detail and releases all listeners', async t => {
    const attached = [];
    const f = fixture(t, {
        popup: true, blank: true, challenge: true, unrelated: true,
        attachPage: page => attached.push(page.url()),
        onVerification: () => assert.deepEqual(attached, [detailUrl])
    });
    const { performance } = await f.run();
    assert.equal(performance.rows.length, 1);
    assert.deepEqual(attached, [detailUrl]);
    assert.equal(f.detail.listenerCount('framenavigated'), 0);
    assert.equal(f.detail.isClosed(), true);
});

test('a product table with a live-looking label cannot open a plan', async t => {
    const f = fixture(t, { headers: ['商品名称', '被投抖音号'] });
    await assert.rejects(f.run(), /直播计划/);
    assert.equal(f.triggers.length, 0);
});

test('a matching title pointing outside the allowed plan routes cannot be clicked', async t => {
    const f = fixture(t, { link: origin + '/other-page' });
    await assert.rejects(f.run(), /直播计划/);
    assert.equal(f.page.url(), origin + '/overall-prom?aavid=' + account);
    assert.equal(f.replays.length, 0);
});

for (const [label, data] of [
    ['duplicate hour', stats([row('0'), row('00:00')])],
    ['incomplete page', stats([row('1')], { TotalCount: 2 })],
    ['wrong date', stats([row('2026-06-02 09:00')])],
    ['non-hour stamp', stats([row('09:10')])],
    ['out-of-bounds rate', stats([row('09', metrics(1, 2, '110%'))])],
    ['missing refund rate with sales', stats([row('09', metrics(1, 2, '-'))])],
    ['empty data without totals', stats([])],
    ['empty data with spend', stats([], { Totals: metrics(2, 0, 0) })],
    ['API error', { ...stats([row('9')]), status_code: 401 }]
]) {
    test('hourly data rejects ' + label + ' without retrying', async t => {
        const f = fixture(t, { replay: () => ({ data }) });
        await assert.rejects(f.run(), /小时明细/);
        assert.equal(f.replays.length, 1);
    });
}

for (const [status, expected] of [[403, 1], [500, 2], [0, 2]]) {
    test('hourly replay limits attempts for HTTP ' + status, async t => {
        const f = fixture(t, { replay: () => ({ status }) });
        await assert.rejects(f.run(), /小时明细/);
        assert.equal(f.replays.length, expected);
    });
}
