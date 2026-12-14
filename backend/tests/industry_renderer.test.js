const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { productBoards } = require('../src/collector/industry/report');

const read = name => fs.readFileSync(path.join(__dirname, '../src/presentation/renderer', name), 'utf8');
const collection = '/api/industry/collection';
const reports = '/api/industry/reports';
const idle = { id: '', state: 'idle', job: null, message: '', reportId: '' };
const job = { kind: 'merchant', period: '近7天', from: '2026-12-25', to: '2026-12-31' };
const running = { ...idle, id: 'task-1', state: 'running', job, message: '第 3 页' };
const merchant = {
    ...job, id: 'm', fetchedAt: '2026-12-31T16:05:06.000Z', rowCount: 1,
    shop: 'chikoku女鞋旗舰店', category: '鞋靴箱包 / 鞋靴 / 女鞋',
    columns: ['店铺名称', '店铺ID', '成交订单数'],
    rows: [{ label: '1', values: ['<鞋店>\u00b7新', '9182345678901234567', '0'] }]
};
const product = {
    ...merchant, id: 'p', kind: 'product', period: '实时', from: '2027-01-01', to: '2027-01-01',
    columns: ['商品名称', '商品ID'], rows: [{ label: '1', values: ['女鞋', '01'] }]
};
const summary = ({ columns, rows, ...meta }) => meta;
const flush = () => new Promise(resolve => setImmediate(resolve));

class Element extends EventTarget {
    dataset = {};
    classList = { toggle() {} };
    attributes = new Map();
    children = [];
    textContent = '';
    setAttribute(key, value) { this.attributes.set(key, String(value)); }
    getAttribute(key) { return this.attributes.get(key); }
    removeAttribute(key) { this.attributes.delete(key); }
    querySelectorAll() { return []; }
    focus() { this.focused = true; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
}

async function dashboard(reply, { enabled = true, electron = false, hash = '#industry', session = new Map() } = {}) {
    const html = read('index.html').replace('<!--INDUSTRY_ENABLED-->', String(enabled))
        .replace('<!--INDUSTRY_BOARDS-->', productBoards.join(','));
    const elements = new Map([...html.matchAll(/<\w+[^>]*\bid="([^"]+)"[^>]*>/g)].map(([tag, id]) => {
        const element = new Element();
        element.id = id;
        element.hidden = /\shidden\b/.test(tag);
        element.disabled = /\sdisabled\b/.test(tag);
        for (const [, name, value] of tag.matchAll(/([\w-]+)="([^"]*)"/g)) element.setAttribute(name, value);
        element.dataset.industry = element.getAttribute('data-industry');
        return [id, element];
    }));
    const get = id => elements.get(id);
    const tabs = [...elements.values()].filter(el => el.getAttribute('role') === 'tab');
    assert.ok(get('industryTab'), 'Missing industry entry');
    const window = new EventTarget();
    window.location = { hash };
    window.sessionStorage = { getItem: key => session.get(key) ?? null, setItem: (key, value) => session.set(key, value) };
    if (electron) window.electronAPI = {};
    const timers = new Set();
    const requests = [];
    const context = vm.createContext({
        window, Event, AbortSignal,
        document: {
            title: 'w-小助手后台', getElementById: get, addEventListener() {}, createElement: () => new Element(),
            querySelectorAll: () => tabs
        },
        Date: class extends Date { static now() { return Date.parse('2026-12-31T16:05:00Z'); } },
        setTimeout(fn) { timers.add(fn); return fn; },
        clearTimeout(fn) { timers.delete(fn); },
        async fetch(url, { method = 'GET', body } = {}) {
            requests.push({ url, method, body: body && JSON.parse(body) });
            const data = await reply(url);
            return data instanceof Response ? data : Response.json(data);
        }
    });
    vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context);
    for (const [, file] of html.matchAll(/<script src="\/((?:verification|industry)\.js)"/g)) vm.runInContext(read(file), context);
    window.dispatchEvent(new Event('DOMContentLoaded'));
    await flush();
    const click = async id => { get(id).click(); await flush(); };
    const change = async (id, value) => {
        get(id).value = value;
        get(id).dispatchEvent(new Event('change'));
        await flush();
    };
    const tick = async () => {
        for (const fn of [...timers]) { timers.delete(fn); fn(); }
        await flush();
    };
    return { get, click, change, tick, requests, document: context.document };
}

test('切走行业榜单后仍提示滑块，可从其他页面停止等待中的任务', async () => {
    let task = running;
    const { get, click, tick, requests, document } = await dashboard(url => {
        if (url === reports) return { reports: [] };
        if (url.endsWith('/stop')) return { ...running, state: 'stopping' };
        return task;
    });
    await click('liveTab');
    assert.ok(get('industryPanel').hidden);
    task = { ...running, waitingForVerification: true };
    await tick();
    assert.equal(get('verificationNotice').hidden, false);
    assert.match(get('verificationTitle').textContent, /行业榜单.*滑块验证码/);
    assert.match(get('verificationHint').textContent, /Chrome.*罗盘/);
    await tick();
    assert.equal(document.title, '【待验证】w-小助手后台');
    await click('verificationStop');
    assert.deepEqual(requests.at(-1), { url: collection + '/stop', method: 'POST', body: { id: running.id } });
    assert.ok(get('verificationNotice').hidden);
    assert.equal(document.title, 'w-小助手后台');
});

test('在其他页面刷新时也能发现等待验证的榜单任务，只读任务状态', async () => {
    let task = { ...running, waitingForVerification: true };
    const { get, tick, requests } = await dashboard(() => task, { hash: '' });
    await tick();
    assert.equal(get('verificationNotice').hidden, false);
    task = running;
    await tick();
    assert.ok(get('verificationNotice').hidden);
    assert.ok(requests.every(request => request.url === collection && request.method === 'GET'));
});

test('没有启用采集的服务在浏览器和桌面端都隐藏行业榜单', async () => {
    for (const electron of [false, true]) {
        const { get, requests } = await dashboard(() => idle, { enabled: false, electron });
        assert.ok(get('industryTab').hidden);
        assert.ok(get('industryPanel').hidden);
        get('performanceTab').dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowRight' }));
        assert.ok(get('liveTab').focused);
        assert.deepEqual(requests, []);
    }
});

test('桌面端可从行业榜单进入商家榜，读取历史并发起所选周期的采集', async () => {
    const { get, click, change, requests } = await dashboard(url => url === reports ? { reports: [] } : idle, { electron: true });
    assert.equal(get('industryTab').hidden, false);
    assert.equal(get('industryPanel').hidden, false);
    await click('industryMerchant');
    await change('industryPeriod', '近1天');
    assert.equal(get('industryCarrier').hidden, false);
    assert.ok(requests.some(request => request.url === reports));
    await click('industryStart');
    assert.deepEqual(requests.find(request => request.method === 'POST'), {
        url: collection + '/start', method: 'POST', body: { kind: 'merchant', period: '近1天' }
    });
});

test('启用采集的总控可通过键盘进入行业榜单', async () => {
    const { get, requests } = await dashboard(url => url === reports ? { reports: [] } : idle, { hash: '' });
    assert.deepEqual(requests, []);
    get('liveTab').dispatchEvent(Object.assign(new Event('keydown'), { key: 'End' }));
    await flush();
    assert.ok(get('industryTab').focused);
    assert.equal(get('industryPanel').hidden, false);
    assert.equal(get('industryTab').tabIndex, 0);
    assert.equal(get('industrySettings'), undefined);
    assert.ok(get('playwrightCategory'));
});

test('商品榜单选择与周期独立记忆，只提交当前子榜，商家隐藏商品选择', async () => {
    const session = new Map();
    const reply = url => url === reports ? { reports: [] } : idle;
    const { get, click, change, requests } = await dashboard(reply, { session });
    const board = get('industryBoard');
    assert.deepEqual(board.children.map(item => item.value), productBoards);
    assert.equal(board.value, '总榜');
    assert.equal(get('industryPeriod').value, '实时');
    await change('industryPeriod', '近1天');
    await change('industryBoard', '直播榜');
    assert.equal(get('industryPeriod').value, '近7天');
    await change('industryPeriod', '近30天');
    await change('industryBoard', '实时爆品挖掘榜');
    assert.equal(get('industryPeriod').value, '实时');
    assert.deepEqual(get('industryPeriod').children.map(item => item.value), ['实时']);
    await change('industryBoard', '商品卡榜');
    assert.equal(get('industryPeriod').value, '实时');
    await change('industryBoard', '总榜');
    assert.equal(get('industryPeriod').value, '近1天');
    await change('industryBoard', '直播榜');
    assert.equal(get('industryPeriod').value, '近30天');
    await click('industryMerchant');
    assert.ok(get('industryBoardField').hidden);
    await click('industryProduct');
    assert.equal(get('industryBoardField').hidden, false);
    assert.equal(board.value, '直播榜');
    assert.ok(requests.every(request => request.method === 'GET'));
    await click('industryStart');
    assert.deepEqual(requests.at(-1).body, { kind: 'product', board: '直播榜', period: '近30天' });
    const reloaded = await dashboard(reply, { session });
    assert.equal(reloaded.get('industryBoard').value, '直播榜');
    assert.equal(reloaded.get('industryPeriod').value, '近30天');
});

test('旧版商品周期只归商品卡榜，默认采集总榜实时，旧任务恢复到商品卡榜', async () => {
    const session = new Map([['industry.selection', JSON.stringify({ kind: 'product', periods: { product: '近30天' } })]]);
    const reply = url => url === reports ? { reports: [] } : idle;
    const { get, click, change, requests } = await dashboard(reply, { session });
    assert.equal(get('industryBoard').value, '总榜');
    assert.equal(get('industryPeriod').value, '实时');
    await click('industryStart');
    assert.deepEqual(requests.at(-1).body, { kind: 'product', board: '总榜', period: '实时' });
    await change('industryBoard', '商品卡榜');
    assert.equal(get('industryPeriod').value, '近30天');
    const active = await dashboard(url => url === collection ? { ...running, job: { ...job, kind: 'product' } } : reply(url));
    assert.equal(active.get('industryBoard').value, '商品卡榜');
    assert.equal(active.get('industryPeriod').value, '近7天');
});

test('商品榜和商家榜预览按支付金额降序，区间依次比较下限和上限，同额保留罗盘顺序', async () => {
    const goods = {
        ...product, board: '总榜', rowCount: 5, columns: ['商品名称', '价格带', '用户支付金额'],
        rows: [
            { label: '1', values: ['单鞋', '¥990', '¥900-¥950'] },
            { label: '2', values: ['凉鞋', '¥180', '¥1,200-¥1,500'] },
            { label: '3', values: ['短靴', '¥100', '¥1,200-¥2,000'] },
            { label: '4', values: ['长靴', '¥200', '¥1,200-¥2,000'] },
            { label: '5', values: ['拖鞋', '¥110', '¥1,100-¥3,000'] }
        ]
    };
    const shops = {
        ...merchant, rowCount: 4, columns: ['店铺名称', '支付金额', '排名变化'],
        rows: [
            { label: '1', values: ['一店', '', '+2'] },
            { label: '2', values: ['二店', '¥9800.5', '新上榜'] },
            { label: '3', values: ['三店', '￥1.2万', '-1'] },
            { label: '4', values: ['四店', '¥0', '0'] }
        ]
    };
    const { get, click } = await dashboard(url => {
        if (url === collection) return idle;
        if (url === reports) return { reports: [summary(goods), summary(shops)] };
        return url.endsWith('/p') ? goods : shops;
    });
    const names = () => get('industryRows').children.map(row => row.children[1].textContent);
    assert.deepEqual(names(), ['短靴', '长靴', '凉鞋', '拖鞋', '单鞋']);
    assert.equal(get('industryHead').children[3].getAttribute('aria-sort'), 'descending');
    const first = get('industryRows').children[0].children;
    assert.equal(first[0].textContent, '1');
    assert.match(first[0].title, /罗盘排名.*3/);
    assert.equal(first[3].textContent, '¥1,200-¥2,000');
    await click('industryMerchant');
    assert.deepEqual(names(), ['三店', '二店', '四店', '一店']);
    assert.equal(get('industryHead').children[2].getAttribute('aria-sort'), 'descending');
    assert.equal(get('industryHead').children[3].textContent, '罗盘排名变化');
    assert.equal(get('industryRows').children[0].children[3].textContent, '-1');
    await click('industryProduct');
    assert.deepEqual(names(), ['短靴', '长靴', '凉鞋', '拖鞋', '单鞋']);
});

test('支付金额整列缺失时不标记金额排名', async () => {
    const missing = {
        ...product, board: '总榜', columns: ['商品名称', '用户支付金额'],
        rows: [{ label: '1', values: ['单鞋', '—'] }]
    };
    const { get } = await dashboard(url => {
        if (url === collection) return idle;
        if (url === reports) return { reports: [summary(missing)] };
        return missing;
    });
    assert.equal(get('industryHead').children[0].textContent, '排名');
    assert.ok(!get('industryHead').children[2].getAttribute('aria-sort'));
});

test('搜索榜识别搜索用户支付金额，切换到缺少金额列的记录后沿用原排名', async () => {
    const search = {
        ...product, board: '搜索榜', rowCount: 2, columns: ['商品名称', '商品曝光人数', '搜索用户支付金额'],
        rows: [
            { label: '1', values: ['单鞋', '200', '¥9.99'] },
            { label: '2', values: ['短靴', '100', '¥10'] }
        ]
    };
    const old = {
        ...search, id: 'old', columns: ['商品名称', '支付金额占比'],
        rows: [{ label: '1', values: ['单鞋', '20%'] }, { label: '2', values: ['短靴', '80%'] }]
    };
    const { get, change } = await dashboard(url => {
        if (url === collection) return idle;
        if (url === reports) return { reports: [summary(search), summary(old)] };
        return url.endsWith('/p') ? search : old;
    });
    await change('industryBoard', '搜索榜');
    assert.equal(get('industryRows').children[0].children[1].textContent, '短靴');
    await change('industryHistory', 'old');
    assert.equal(get('industryRows').children[0].children[1].textContent, '单鞋');
    assert.ok(get('industryHead').children.every(cell => !cell.getAttribute('aria-sort')));
});

test('商品卡榜兼容旧记录，切换子榜时历史、预览和下载不受迟到的旧请求影响', async () => {
    const delayed = Promise.withResolvers();
    const live = { ...product, id: 'live', board: '直播榜' };
    const old = { ...live, id: 'old' };
    const { get, change } = await dashboard(url => {
        if (url === collection) return idle;
        if (url === reports) return { reports: [summary(product), summary(live), summary(old)] };
        if (url.endsWith('/p')) return delayed.promise;
        return url.endsWith('/old') ? old : live;
    });
    assert.ok(get('industryHistory').hidden);
    await change('industryBoard', '商品卡榜');
    assert.equal(get('industryHistory').value, 'p');
    await change('industryBoard', '直播榜');
    assert.deepEqual(get('industryHistory').children.map(item => item.value), ['live', 'old']);
    await change('industryHistory', 'old');
    delayed.resolve(product);
    await flush();
    assert.equal(get('industryCsv').href, reports + '/old/csv');
    await change('industryBoard', '搜索榜');
    assert.ok(get('industryExports').hidden);
    assert.match(get('industryEmpty').textContent, /搜索榜/);
    await change('industryBoard', '直播榜');
    assert.equal(get('industryJson').href, reports + '/old/json');
    await change('industryBoard', '商品卡榜');
    assert.equal(get('industryJson').href, reports + '/p/json');
});

test('恢复商品子榜采集，切换到同周期的另一榜时明确原任务且不覆盖当前预览', async () => {
    const searchJob = { ...job, kind: 'product', board: '搜索榜' };
    const search = { ...product, ...searchJob, id: 'search' };
    const live = { ...search, id: 'live', board: '直播榜' };
    let task = { ...running, job: searchJob };
    const { get, change, tick } = await dashboard(url => {
        if (url === collection) return task;
        if (url === reports) return { reports: [summary(live), summary(search)] };
        return url.endsWith('/live') ? live : search;
    });
    assert.equal(get('industryBoard').value, '搜索榜');
    assert.equal(get('industryPeriod').value, '近7天');
    await change('industryBoard', '直播榜');
    assert.match(get('industryStatus').textContent, /搜索榜 近7天 第 3 页/);
    task = { ...task, state: 'completed', reportId: 'search', message: '采集完成' };
    await tick();
    assert.equal(get('industryStatus').textContent, '');
    assert.equal(get('industryJson').href, reports + '/live/json');
    await change('industryBoard', '搜索榜');
    assert.equal(get('industryStatus').textContent, '采集完成');
    assert.equal(get('industryJson').href, reports + '/search/json');
});

test('each ranking remembers its period and only explicit collection submits a job', async () => {
    const { get, click, change, requests } = await dashboard(url => {
        if (url === reports) return { reports: [] };
        if (url.endsWith('/start')) return Response.json({ error: '千川\u00b7采集中' }, { status: 409 });
        return idle;
    });
    assert.equal(get('industryPanel').hidden, false);
    const period = get('industryPeriod');
    assert.equal(period.value, '实时');
    assert.equal(get('industryRange').textContent, '2027-01-01');
    await change('industryPeriod', '近1天');
    await click('industryMerchant');
    assert.equal(period.value, '近7天');
    assert.deepEqual(period.children.map(item => item.value), ['近1天', '近7天', '近30天']);
    assert.match(get('industryRange').textContent, /^预计 2026-12-25.*2026-12-31/);
    await change('industryPeriod', '近30天');
    await click('industryProduct');
    assert.equal(period.value, '近1天');
    await click('industryMerchant');
    assert.equal(period.value, '近30天');
    assert.ok(requests.every(request => request.method === 'GET'));
    await click('industryStart');
    assert.deepEqual(requests.filter(request => request.method === 'POST'), [
        { url: collection + '/start', method: 'POST', body: { kind: 'merchant', period: '近30天' } }
    ]);
    assert.match(get('industryStatus').textContent, /千川 采集中/);
    assert.equal(get('industryStart').disabled, false);
    await click('industryProduct');
    assert.equal(get('industryStatus').textContent, '');
    await click('industryStart');
    await change('industryPeriod', '近7天');
    assert.equal(get('industryStatus').textContent, '');
});

test('商家榜固定经营载体不限，旧商品卡记录和新记录可分别预览和导出', async () => {
    const all = { ...merchant, id: 'all', carrier: '不限', shop: '全部店铺' };
    const { get, click, change } = await dashboard(url => {
        if (url === collection) return idle;
        if (url === reports) return { reports: [summary(all), summary(merchant), summary(product)] };
        return url.endsWith('/all') ? all : merchant;
    });
    assert.ok(read('index.html').includes('经营载体 不限'));
    assert.ok(get('industryCarrier').hidden);
    await click('industryMerchant');
    assert.equal(get('industryCarrier').hidden, false);
    const history = get('industryHistory');
    assert.deepEqual(history.children.map(item => item.value), ['all', 'm']);
    assert.match(history.children[0].textContent, /近7天 +不限$/);
    assert.match(history.children[1].textContent, /近7天 +商品卡$/);
    assert.match(get('industrySummary').textContent, /全部店铺/);
    assert.equal(get('industryCsv').href, reports + '/all/csv');
    await change('industryHistory', 'm');
    assert.ok(get('industrySummary').textContent.includes(merchant.shop));
    assert.equal(get('industryJson').href, reports + '/m/json');
    await click('industryProduct');
    assert.ok(get('industryCarrier').hidden);
    await change('industryBoard', '商品卡榜');
    assert.match(history.children[0].textContent, /实时$/);
    await click('industryMerchant');
    assert.equal(history.value, 'm');
});

test('商家榜采集完成后保留罗盘实际统计日期，切换周期不沿用上一任务区间', async () => {
    let task = { ...running, job: { ...job, period: '近1天', from: '2026-12-30', to: '2026-12-30', requestedTo: '2026-12-31' } };
    const { get, tick, change } = await dashboard(url => url === reports ? { reports: [] } : task);
    assert.equal(get('industryRange').textContent, '2026-12-30');
    task = { ...task, state: 'completed', message: '已采集 200 条' };
    await tick();
    assert.equal(get('industryRange').textContent, '2026-12-30');
    await change('industryPeriod', '近7天');
    assert.match(get('industryRange').textContent, /2026-12-25.*2026-12-31/);
});

test('a restored job shows progress and a late running poll cannot undo stop', async () => {
    const delayed = Promise.withResolvers();
    let task = running;
    const { get, click, tick, requests } = await dashboard(url => {
        if (url === reports) return { reports: [] };
        if (url.endsWith('/stop')) return { ...running, state: 'stopping', message: '' };
        return task;
    });
    assert.equal(get('industryMerchant').getAttribute('aria-pressed'), 'true');
    assert.match(get('industryStatus').textContent, /第 3 页/);
    task = delayed.promise;
    await tick();
    await click('industryStop');
    assert.deepEqual(requests.at(-1), { url: collection + '/stop', method: 'POST', body: { id: 'task-1' } });
    delayed.resolve(running);
    await flush();
    assert.ok(get('industryStop').disabled);
    task = { ...running, state: 'stopped', message: '' };
    await tick();
    assert.ok(get('industryStop').hidden);
    assert.equal(get('industryStart').disabled, false);
    assert.match(get('industryStatus').textContent, /已停止/);
});

test('reload restores both periods and the selected board in this tab, with active jobs taking priority', async () => {
    const session = new Map();
    let task = idle;
    const reply = url => {
        if (url === collection) return task;
        if (url === reports) return { reports: [summary(merchant), summary(product)] };
        return url.endsWith('/m') ? merchant : product;
    };
    const first = await dashboard(reply, { session });
    await first.change('industryPeriod', '近30天');
    await first.click('industryMerchant');
    await first.change('industryPeriod', '近1天');
    const reloaded = await dashboard(reply, { session });
    assert.equal(reloaded.get('industryHistory').value, 'm');
    assert.equal(reloaded.get('industryPeriod').value, '近1天');
    await reloaded.click('industryProduct');
    assert.equal(reloaded.get('industryPeriod').value, '近30天');
    const fresh = await dashboard(reply);
    assert.equal(fresh.get('industryPeriod').value, '实时');
    task = running;
    const active = await dashboard(reply, { session });
    assert.equal(active.get('industryHistory').value, 'm');
    assert.equal(active.get('industryPeriod').value, '近7天');
    assert.equal(active.get('industryStop').hidden, false);
});

test('an explicit selection during startup survives a delayed active job response', async () => {
    const delayed = Promise.withResolvers();
    const { get, change } = await dashboard(url => url === reports ? { reports: [] } : delayed.promise);
    await change('industryPeriod', '近1天');
    delayed.resolve(running);
    await flush();
    assert.equal(get('industryProduct').getAttribute('aria-pressed'), 'true');
    assert.equal(get('industryPeriod').value, '近1天');
    assert.equal(get('industryStop').hidden, false);
});

test('a rejected start immediately reveals a job started from another tab', async () => {
    let task = idle;
    const { get, click } = await dashboard(url => {
        if (url === reports) return { reports: [] };
        if (url.endsWith('/start')) {
            task = running;
            return Response.json({ error: '浏览器忙' }, { status: 409 });
        }
        return task;
    });
    await click('industryStart');
    assert.equal(get('industryStop').hidden, false);
    assert.match(get('industryStatus').textContent, /第 3 页/);
});

test('completion selects the new report, preserving text, rank, dynamic columns and both download links', async () => {
    let task = idle;
    const { get, click, tick, change } = await dashboard(url => {
        if (url.endsWith('/start')) return task = running;
        if (url === collection) return task;
        if (url === reports) return { reports: task.reportId ? [summary(merchant), { ...summary(merchant), id: 'old' }] : [] };
        if (url.endsWith('/old')) return { ...merchant, id: 'old' };
        return merchant;
    });
    await click('industryMerchant');
    await click('industryStart');
    assert.equal(get('industryStop').hidden, false);
    task = { ...running, state: 'completed', reportId: 'm', message: '' };
    await tick();
    assert.equal(get('industryHistory').value, 'm');
    assert.match(get('industryHistory').children[0].textContent, /2027-01-01 00:05:06/);
    assert.deepEqual(get('industryHead').children.map(cell => cell.textContent), ['排名', ...merchant.columns]);
    assert.deepEqual(get('industryRows').children[0].children.map(cell => cell.textContent),
        ['1', '<鞋店> 新', '9182345678901234567', '0']);
    assert.equal(get('industryCsv').href, reports + '/m/csv');
    assert.equal(get('industryJson').href, reports + '/m/json');
    await change('industryHistory', 'old');
    assert.equal(get('industryJson').href, reports + '/old/json');
});

test('switching boards discards a late preview and never exports the wrong report', async () => {
    const delayed = Promise.withResolvers();
    const { get, click, change } = await dashboard(url => {
        if (url === collection) return idle;
        if (url === reports) return { reports: [summary(product), summary(merchant)] };
        return url.endsWith('/p') ? delayed.promise : merchant;
    });
    await change('industryBoard', '商品卡榜');
    assert.ok(get('industryExports').hidden);
    await click('industryMerchant');
    delayed.resolve(product);
    await flush();
    assert.equal(get('industryHistory').children.length, 1);
    assert.equal(get('industryHistory').value, 'm');
    assert.equal(get('industryRows').children[0].children[1].textContent, '<鞋店> 新');
    assert.equal(get('industryCsv').href, reports + '/m/csv');
    assert.equal(get('industryExports').hidden, false);
});
