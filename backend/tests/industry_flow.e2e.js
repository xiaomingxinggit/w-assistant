const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');
const { account, collectRanking } = require('./industry_fixture');
const { rankTarget } = require('../src/collector/industry/report');

const origin = 'https://compass.jinritemai.com';
const category = '鞋靴箱包 / 鞋靴 / 女鞋';
const boards = ['总榜', '搜索榜', '直播榜', '商品卡榜', '达人带货榜', '短视频榜', '实时爆品挖掘榜', '退后购买榜', '同行低退榜'];
const productPaths = {
    总榜: '/compass_api/shop/product/product_rank/market_hot_sale',
    搜索榜: '/compass_api/shop/mall/product_rank/search',
    直播榜: '/compass_api/shop/product/product_rank/live_product'
};

function dates({ from, to, dateType }) {
    const day = value => value.replaceAll('-', '/') + ' 00:00:00';
    return { begin_date: day(from), end_date: day(to), date_type: dateType };
}

function tabs(names, current) {
    return names.map(name => {
        const state = current === name ? ' aurora-tabs-tab-active' : '';
        return `<button class="aurora-tabs-tab${state}"><span>${name}</span></button>`;
    }).join('');
}

function fixture(product, path, source, initialCategory = category) {
    const urls = [];
    if (source) {
        const wrong = { ...source, category_id: source.category_id + ',123', fixture: 'PRIVATE-wrong' };
        for (const params of [wrong, source]) urls.push(path + '?' + new URLSearchParams(params));
    }
    return `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
    <header id="compass-shop-header">
      <button class="ecom-dropdown-trigger"><span id="shop"></span></button>
      <button class="ecom-dropdown-trigger" id="menu">商品卡</button>
      <div hidden class="ecom-dropdown"><button>商家榜单</button><button>商品榜单</button></div>
    </header>
    <main hidden>
      <div id="boards">${product ? tabs(boards, '商品卡榜') : tabs(['总榜'], '总榜')}</div>
      <button class="aurora-cascader">${initialCategory}</button>
      <div id="dates">${tabs(['实时', '近1天', '近7天', '近30天'], product ? '实时' : '近7天')}</div>
      ${['鞋靴箱包', '鞋靴', '女鞋', '高跟鞋']
          .map(name => '<div class="aurora-cascader-menu" hidden><button>' + name + '</button></div>')
          .join('')}
    </main>
    <script>
      const get = url => fetch(url, { headers: { 'x-fixture': 'ui' } }).then(r => r.json())
      get('/ecomauth/loginv1/get_account_info?login_source=compass').then(({ data }) => {
        document.querySelector('#shop').textContent = data.account_name
      })
      async function loadRank() {
        // 先送达同一接口、同一周期但多了第四级的响应。
        for (const url of ${JSON.stringify(urls)}) await get(url)
      }
      const dropdown = document.querySelector('.ecom-dropdown')
      document.querySelector('#menu').onmouseenter = () => { dropdown.hidden = false }
      dropdown.onclick = event => {
        const product = event.target.textContent === '商品榜单'
        history.pushState(null, '', '/shop/chance/merchandise-' + (product ? 'product' : 'shop') + '-rank')
        dropdown.hidden = true
        document.querySelector('main').hidden = false
        if (!product) loadRank()
      }
      const cascader = document.querySelector('.aurora-cascader')
      const levels = [...document.querySelectorAll('.aurora-cascader-menu')]
      cascader.onclick = () => { levels[0].hidden = false }
      levels.forEach((level, i) => {
        level.onmouseenter = () => {
          if (i !== 2) record('悬停' + level.textContent)
          if (levels[i + 1]) levels[i + 1].hidden = false
        }
      })
      levels[2].onclick = () => {
        cascader.textContent = '${category}'
        for (const level of levels) level.hidden = true
      }
      // 商品实时已选但命中缓存，进入页面、切类目和重复点击均不触发目标 GET。
      for (const button of document.querySelectorAll('.aurora-tabs-tab')) button.onclick = () => {
        const active = button.parentElement.querySelector('.aurora-tabs-tab-active')
        if (active === button) return
        active.classList.remove('aurora-tabs-tab-active')
        button.classList.add('aurora-tabs-tab-active')
        if (button.textContent === '近1天' && cascader.textContent === '${category}') loadRank()
      }
      function checkPointer(event) {
        const button = event.target.closest('button')
        if (!button || button.id === 'captcha_container') return
        const pointer = document.querySelector('[data-compass-glow] [data-compass-pointer]')?.getBoundingClientRect()
        if (!pointer || Math.hypot(pointer.left + 3 - event.clientX, pointer.top + 3 - event.clientY) > 2) {
          record('指针未对准' + button.textContent)
        }
      }
      document.addEventListener('pointermove', checkPointer, true)
      document.addEventListener('pointerdown', checkPointer, true)
      document.addEventListener('click', event => {
        const button = event.target.closest('button')
        if (button) record(event.isTrusted ? button.textContent : '非真实点击')
      }, true)
    </script>`;
}

function rankData(product, total, pageSize, pageNo, valid) {
    const page_result = { page_no: pageNo, page_size: pageSize, total };
    const start = (pageNo - 1) * pageSize;
    const ranks = Array.from({ length: Math.min(total - start, pageSize) }, (_, i) => start + i + 1);
    const name = rank => (valid ? (product ? '商品' : '商家') + rank : 'PRIVATE-干扰数据');
    if (product) {
        return {
            page_result,
            data_head: [{ index_display: '用户支付金额', index_name: 'pay_amt' }],
            card_list: ranks.map(rank => ({
                rank,
                product_info: { name: name(rank), id: String(1000 + rank), price_bin: '¥20-¥30' },
                shop_info: { shop_name: '鞋店', shop_id: '33' },
                promote: { unit: 'nan' },
                pay_amt: {
                    value_range: [
                        { unit: 'price', value: rank * 100 },
                        { unit: 'price', value: rank * 200 }
                    ]
                }
            }))
        };
    }
    const data = ranks.map(rank => ({
        cell_info: {
            is_self: { value: { unit: 5, value: 0 } },
            rank: { index_values: { value: { unit: 5, value: rank } } },
            shop: { shop: { shop_name: name(rank), shop_id: String(1000 + rank) } },
            pay_amt: { index_values: { value: { unit: 3, value: rank * 100 } } }
        }
    }));
    data.unshift({ cell_info: { is_self: { value: { unit: 5, value: 1 } } } });
    return { module_data: { search_shop_rank: { compass_general_table_value: { page_result, data } } } };
}

async function offlinePage(t, html, rankResponse) {
    const browser = await chromium.launch({
        channel: 'chrome',
        headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking']
    });
    t.after(() => browser.close());
    const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
    const page = await context.newPage();
    const actions = [], failures = [];
    await page.exposeBinding('record', (_, action) => actions.push(action));
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const ok = data => route.fulfill({ json: { st: 0, data } });
        try {
            assert.equal(request.method(), 'GET');
            assert.equal(url.origin, origin);
            if (url.pathname === '/shop') {
                return route.fulfill({
                    contentType: 'text/html; charset=utf-8',
                    body: html
                });
            }
            if (url.pathname === '/ecomauth/loginv1/get_account_info') {
                return ok(account);
            }
            assert.ok(rankResponse, '页面表格不应请求其他榜单的接口');
            const result = await rankResponse(url, request.headers()['x-fixture'] === 'ui');
            if (result === null) return route.fulfill({ status: 503 });
            return ok(result);
        } catch (error) {
            failures.push(error.message);
            await route.abort();
        }
    });
    return { page, actions, failures };
}

async function runFlow(t, query, initialCategory = category) {
    const product = query.kind === 'product';
    const total = product ? 21 : 200;
    const pageSize = product ? 10 : 20;
    const path = '/compass_api/shop/mall/' + (product ? 'product_rank/product_card_hot_v2' : 'market/shop_rank');
    const target = rankTarget(query);
    const source = {
        industry_id: '16',
        page_size: String(pageSize),
        page_no: '1',
        activity_id: '',
        fixture: 'PRIVATE-source',
        ...dates(product ? rankTarget({ kind: 'product', period: '近1天' }) : target),
        ...(product
            ? {
                  category_id: '1000000957,1000000961',
                  brand_type: '-1',
                  sort_field: 'pay_amt',
                  is_asc: 'false',
                  price_bin: '不限',
                  search_info: '',
                  rank_data_type: '1',
                  top_myshop: 'false'
              }
            : {
                  category_id: '1000000961',
                  content_type: '3',
                  rank_type: '0',
                  brand_type: '0',
                  is_activity: 'false',
                  pay_amt_lower: '-1',
                  pay_amt_upper: '-1'
              })
    };
    const pages = [], logs = [];
    const html = fixture(product, path, source, initialCategory);
    const { page, actions, failures } = await offlinePage(t, html, (url, fromUI) => {
        assert.equal(url.pathname, path);
        const params = url.searchParams;
        const pageNo = Number(params.get('page_no'));
        if (!fromUI) {
            const expected = { ...source, ...dates(target), page_no: String(pageNo) };
            if (!product) expected.content_type = '0';
            assert.deepEqual([...params].sort(), Object.entries(expected).sort());
            pages.push(pageNo);
            if (!product && pageNo === 2 && pages.length === 2) return null;
        }
        const valid = params.get('category_id') === source.category_id && !fromUI;
        return rankData(product, total, pageSize, pageNo, valid);
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const result = await collectRanking({
        page,
        target,
        signal: AbortSignal.timeout(45000),
        progress: line => logs.push(line)
    }).catch(error => {
        throw new Error([error.message, ...failures, ...actions, ...logs].join(' / '));
    });
    assert.deepEqual(failures, []);
    assert.equal(page.listenerCount('request'), 0);
    assert.equal(result.shop, 'chikoku鞋类旗舰店');
    assert.doesNotMatch(JSON.stringify([result, logs]), /PRIVATE/);
    assert.deepEqual(
        actions,
        product ? ['商品榜单', initialCategory, '悬停鞋靴箱包', '悬停鞋靴', '女鞋', '近1天'] : ['商家榜单']
    );
    assert.deepEqual(pages, product ? [1, 2, 3] : [1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(logs.filter(line => line.includes('第 2 页加载失败，正在重试 1/3')).length, product ? 0 : 1);
    assert.deepEqual(
        result.rows.map(row => [row.label, row.values[0]]),
        Array.from({ length: total }, (_, i) => [String(i + 1), (product ? '商品' : '商家') + (i + 1)])
    );
}

test('罗盘商家榜从商品卡切到不限，第二页 503 后只重试该页并采满 200 名', t =>
    runFlow(t, { kind: 'merchant', period: '近7天' }));

test('商家榜加载失败且未捕获请求时，点击时间选项再取原周期的不限数据', async t => {
    const target = rankTarget({ kind: 'merchant', period: '近7天' });
    const params = {
        ...dates(rankTarget({ kind: 'merchant', period: '近1天' })), page_size: '20', page_no: '1', industry_id: '16', activity_id: '',
        category_id: '1000000961', content_type: '3', rank_type: '0', brand_type: '0',
        is_activity: 'false', pay_amt_lower: '-1', pay_amt_upper: '-1'
    };
    const path = '/compass_api/shop/mall/market/shop_rank';
    const html = fixture(false, path, params).replace('if (!product) loadRank()', '') +
        `<div class="aurora-table-wrapper"><div>加载失败 <button>刷新</button></div></div>`;
    const { page, actions, failures } = await offlinePage(t, html, (url, fromUI) => {
        assert.equal(url.searchParams.get('content_type'), fromUI ? '3' : '0');
        assert.equal(url.searchParams.get('date_type'), fromUI ? '20' : '21');
        return rankData(false, 5, 20, 1, !fromUI);
    });
    const result = await collectRanking({ page, target, signal: AbortSignal.timeout(7000) });
    assert.deepEqual(failures, []);
    assert.deepEqual(actions, ['商家榜单', '近1天']);
    assert.equal(result.rows[0].values[0], '商家1');
});

async function openIndustryDashboard(t, page) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'industry-dashboard-'));
    const server = new CollectorServer({
        port: 0, dataDir: dir, settingsDir: dir,
        browserCollection: {
            connect: async () => ({ page, close: async () => {} }), collectRanking,
            checkPlaywrightExtensions: async () => ({})
        }
    });
    t.after(async () => {
        await new Promise(resolve => server.stop(resolve));
        assert.equal(path.dirname(dir), os.tmpdir());
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, address) => err ? reject(err) : resolve(address)));
    const dashboard = await page.context().newPage();
    dashboard.setDefaultTimeout(8500);
    await dashboard.goto('http://127.0.0.1:' + port + '/#industry');
    return dashboard;
}

test('行业榜单筛选栏的控件垂直居中，窄屏换行后上下留白相等', async t => {
    const { page } = await offlinePage(t);
    const dashboard = await openIndustryDashboard(t, page);
    const bar = dashboard.locator('.industry-controls');
    await bar.getByRole('button', { name: '开始采集' }).waitFor();
    for (const width of [1282, 390]) {
        await dashboard.setViewportSize({ width, height: 982 });
        const { top, bottom, offsets } = await bar.evaluate(element => {
            const bounds = element.getBoundingClientRect();
            const items = Array.from(element.children, child => child.getBoundingClientRect()).filter(rect => rect.height);
            return {
                top: Math.min(...items.map(rect => rect.top)) - bounds.top,
                bottom: bounds.bottom - Math.max(...items.map(rect => rect.bottom)),
                offsets: items.map(rect => (rect.top + rect.bottom - bounds.top - bounds.bottom) / 2)
            };
        });
        assert.equal(top, bottom);
        if (width === 1282) assert.ok(offsets.every(offset => Math.abs(offset) < 1));
    }
});

test('Web 总控在其他选项卡也显示罗盘滑块提醒，人工完成后继续，也可直接停止', async t => {
    const target = rankTarget({ kind: 'merchant', period: '近7天' });
    const params = {
        ...dates(target), page_size: '20', page_no: '1', industry_id: '16', activity_id: '',
        category_id: '1000000961', content_type: '3', rank_type: '0', brand_type: '0',
        is_activity: 'false', pay_amt_lower: '-1', pay_amt_upper: '-1'
    };
    const html = fixture(false, '/compass_api/shop/mall/market/shop_rank', params) + `
        <button id="captcha_container" hidden>模拟人工验证</button>
        <script>
          const challenge = document.getElementById('captcha_container')
          challenge.hidden = !!sessionStorage.getItem('verified')
          sessionStorage.removeItem('verified')
          challenge.onclick = () => {
            sessionStorage.setItem('verified', '1')
            challenge.hidden = true
          }
        </script>`;
    const { page, actions, failures } = await offlinePage(t, html, () => rankData(false, 5, 20, 1, true));
    const dashboard = await openIndustryDashboard(t, page);
    const title = await dashboard.title();
    const alert = dashboard.getByRole('alert').filter({ hasText: '滑块验证码' });
    await dashboard.getByRole('button', { name: '商家榜单' }).click();
    for (const cancel of [false, true]) {
        await dashboard.getByRole('button', { name: '开始采集' }).click();
        await dashboard.getByRole('tab', { name: '直播监控' }).click();
        await alert.waitFor();
        const overlay = page.locator('#w-assistant-collection-status');
        await overlay.getByText('待验证').waitFor({ timeout: 2000 });
        assert.equal(await dashboard.locator('#w-assistant-collection-status').count(), 0);
        assert.equal(await dashboard.title(), '【待验证】' + title);
        assert.match(await alert.textContent(), /Chrome.*罗盘/);
        assert.equal(actions.filter(name => name === '商家榜单').length, cancel ? 1 : 0);
        if (cancel) await dashboard.getByRole('button', { name: '停止采集' }).click();
        else await page.getByRole('button', { name: '模拟人工验证' }).click({ timeout: 2000 });
        await alert.waitFor({ state: 'hidden' });
        assert.equal(await dashboard.title(), title);
        await dashboard.getByRole('tab', { name: '行业榜单' }).click();
        await dashboard.locator('#industryStatus').filter({ hasText: cancel ? '采集已停止' : '已采集 5 条' }).waitFor();
        await overlay.waitFor({ state: 'detached', timeout: 2000 });
    }
    assert.deepEqual(failures, []);
    assert.equal(actions.filter(name => name === '商家榜单').length, 1);
    assert.equal(await dashboard.locator('#industryHistory option').count(), 1);
});
test('罗盘商品榜从男鞋切换至三级女鞋，实时缓存未发请求时从近1天模板补取实时榜', t =>
    runFlow(t, { kind: 'product', period: '实时' }, '鞋靴箱包 / 鞋靴 / 男鞋'));

function boardFixture(changeHeader = false) {
    return fixture(true) + `<script>
      const table = document.createElement('div')
      table.className = 'aurora-table-wrapper'
      document.querySelector('main').append(table)
      const current = id => document.querySelector('#' + id + ' .aurora-tabs-tab-active').textContent
      function render(number) {
        const title = current('boards') + current('dates')
        const last = number === 2
        const metric = last && ${changeHeader} ? '点击次数' : '用户支付金额'
        const rows = Array.from({ length: last ? 2 : 10 }, (_, i) => {
          const rank = (number - 1) * 10 + i + 1
          const badge = rank <= 3 ? '<svg aria-label="TOP ' + rank + '" width="16" height="16"></svg>' : rank
          const position = rank === 1 ? '<svg></svg><div><svg></svg>12</div>' : badge + '<div>↑ 12</div>'
          return '<tr class="aurora-table-row"><td>' + position + '</td>' +
            '<td><a href="/shop/item?token=PRIVATE">' + title + '女鞋' + rank + '</a></td>' +
            '<td>同一家鞋店</td><td>¥' + rank * 100 + '</td></tr>'
        }).join('')
        table.innerHTML =
          '<table><thead><tr><th>排名</th><th>商品信息</th><th>店铺信息</th><th>' + metric + '</th></tr></thead>' +
          '<tbody>' + rows + '</tbody></table>' +
          '<div class="aurora-pagination"><span class="aurora-pagination-total-text">共 12 条</span>' +
          '<span class="aurora-pagination-item-active">' + number + '</span>' +
          '<button class="aurora-pagination-next' + (last ? ' aurora-pagination-disabled' : '') +
          '" aria-disabled="' + last + '">下一页</button></div>'
        table.querySelector('button').onclick = () => { if (!last) refresh(2) }
      }
      let timer
      function refresh(number) {
        clearTimeout(timer)
        table.setAttribute('aria-busy', 'true')
        timer = setTimeout(() => {
          render(number)
          table.setAttribute('aria-busy', 'false')
        }, 240)
      }
      for (const id of ['boards', 'dates']) document.getElementById(id).onclick = () => refresh(1)
      render(1)
    </script>`;
}

for (const board of boards.slice(4)) {
    test('罗盘商品子榜切换到' + board + '后等待新表并采集至尾页', async t => {
        const period = board === '实时爆品挖掘榜' ? '实时' : '近7天';
        const target = rankTarget({ kind: 'product', board, period });
        const { page, actions, failures } = await offlinePage(t, boardFixture());
        const progress = [];
        const result = await collectRanking({ page, target, signal: AbortSignal.timeout(12000), progress: line => progress.push(line) });
        assert.deepEqual(progress.slice(-2), ['第 1 页 已采集 10/12 条', '第 2 页 已采集 12/12 条']);
        assert.deepEqual(failures, []);
        assert.deepEqual(actions, ['商品榜单', board, ...(period === '实时' ? [] : [period]), '下一页']);
        assert.equal(page.listenerCount('request'), 0);
        assert.equal(result.shop, 'chikoku鞋类旗舰店');
        assert.doesNotMatch(JSON.stringify(result), /PRIVATE|商品卡榜/);
        assert.equal(result.rows.length, 12);
        const amount = result.columns.indexOf('用户支付金额');
        assert.notEqual(amount, -1);
        for (const [i, row] of result.rows.entries()) {
            assert.equal(row.label, String(i + 1));
            assert.ok(row.values.includes(board + period + '女鞋' + (i + 1)));
            assert.ok(row.values.includes('同一家鞋店'));
            assert.equal(row.values[amount], '¥' + (i + 1) * 100);
        }
    });
}

test('罗盘商品子榜翻页后指标更换时拒绝混合归档', async t => {
    const target = rankTarget({ kind: 'product', board: '短视频榜', period: '近7天' });
    const { page, actions, failures } = await offlinePage(t, boardFixture(true));
    await assert.rejects(collectRanking({ page, target, signal: AbortSignal.timeout(12000) }), /表头|指标|列/);
    assert.deepEqual(failures, []);
    assert.equal(actions.at(-1), '下一页');
    assert.equal(page.listenerCount('request'), 0);
});

test('表格按罗盘显示日期校验，拒绝日期滞后的同名周期', async t => {
    const target = rankTarget({ kind: 'product', board: '短视频榜', period: '近7天' });
    const html = boardFixture().replace('<div id="dates">', '<div id="dates"><span>2020/02/01 - 2020/02/07</span>');
    const { page } = await offlinePage(t, html);
    await assert.rejects(collectRanking({ page, target, signal: AbortSignal.timeout(7000) }), /日期/);
});

test('表格商品榜首屏空白无请求时点击其他周期再切回，采集原选周期', async t => {
    const target = rankTarget({ kind: 'product', board: '短视频榜', period: '近7天' });
    const html = boardFixture() + `<script>
        document.getElementById('dates').onclick = () => {
            if (window.blank) return refresh(1)
            window.blank = true
            clearTimeout(timer)
            table.innerHTML = ''
            table.setAttribute('aria-busy', 'false')
        }
    </script>`;
    const { page, actions } = await offlinePage(t, html);
    const result = await collectRanking({ page, target, signal: AbortSignal.timeout(8500) });
    assert.deepEqual(actions, ['商品榜单', '短视频榜', '近7天', '近1天', '近7天', '下一页']);
    assert.equal(result.rows[0].values[0], '短视频榜近7天女鞋1');
});

test('表格商品榜第二页加载失败后只刷新当前页', async t => {
    const target = rankTarget({ kind: 'product', board: '短视频榜', period: '近7天' });
    const html = boardFixture().replace('const last = number === 2', `
        if (number === 2 && !window.failed) {
          window.failed = true
          table.innerHTML = '<div>加载失败<button onclick="render(2)">刷新</button></div>'
          return
        }
        const last = number === 2`);
    const { page, actions } = await offlinePage(t, html);
    const result = await collectRanking({ page, target, signal: AbortSignal.timeout(7000) });
    assert.equal(result.rows.length, 12);
    assert.deepEqual(actions, ['商品榜单', '短视频榜', '近7天', '下一页', '刷新']);
});

test('页面未显示加载动画时，等待周期变更的在途请求再读取表格', async t => {
    const target = rankTarget({ kind: 'product', board: '短视频榜', period: '近7天' });
    const html = boardFixture() + '<script>' +
        'document.getElementById("dates").onclick = async () => {' +
        'clearTimeout(timer);render(1);table.innerHTML = table.innerHTML.replaceAll("近7天","实时");' +
        'table.setAttribute("aria-busy","false");await get("/compass_api/shop/product/product_rank/fixture");render(1)}' +
        '</script>';
    const { page } = await offlinePage(t, html, async () => new Promise(resolve => setTimeout(() => resolve({}), 750)));
    const result = await collectRanking({ page, target, signal: AbortSignal.timeout(7000) });
    assert.equal(result.rows[0].values[0], '短视频榜近7天女鞋1');
    assert.equal(page.listenerCount('requestfinished'), 0);
});

function apiProducts(board, pageNo) {
    const page_result = { page_no: pageNo, page_size: 10, total: 11 };
    const positions = pageNo === 2 ? [11] : Array.from({ length: 10 }, (_, i) => i + 1);
    const shop = { shop_name: '鞋店', shop_id: '111' };
    const price = { value_range: [{ unit: 'price', value: 20000 }] };
    if (board === '搜索榜') {
        const data = positions.map(rank => ({ cell_info: {
            rank: { index_values: { value: { value: rank, unit: 5 } } },
            product: { product: { product_id: String(rank), product_name: board + rank, price_bin: '¥88' } },
            shop: { shop }, word_list: { str_list: ['鞋'] },
            pay_amt: { index_values: { value: { unit: 3, value: 20000 } } }
        } }));
        return { module_data: { search_product_rank: { compass_general_table_value: { page_result, data } } } };
    }
    return {
        page_result,
        data_result: positions.map(rank => ({
            product_info: { rank, name: board + rank, id: String(rank), shop_list: [shop] },
            ...(board === '总榜' ? { new_pay_amt: price } : { pay_amt: price, author_list: [], live_room_cnt: {} })
        }))
    };
}

test('总榜已监听到近7天首页时原地重放实时榜，不点击日期或再获取备用模板', async t => {
    const board = '总榜';
    const path = productPaths[board];
    const target = rankTarget({ kind: 'product', board, period: '实时' });
    const params = {
        begin_date: '2026/12/05 00:00:00', end_date: '2026/12/11 00:00:00', date_type: '21',
        industry_id: '16', category_id: '1000000957,1000000961', page_size: '10', page_no: '1',
        activity_id: '', brand_type: '-1', price_bin: '不限', search_info: '', rank_data_type: '1'
    };
    const html = fixture(true, path, params)
        .replace(tabs(boards, '商品卡榜'), tabs(boards, board))
        .replace(tabs(['实时', '近1天', '近7天', '近30天'], '实时'), tabs(['实时', '近1天', '近7天', '近30天'], '近7天'))
        .replace('if (!product) loadRank()', 'setTimeout(loadRank, 150)');
    const pages = [];
    const { page, actions, failures } = await offlinePage(t, html, (url, fromUI) => {
        assert.equal(url.pathname, path);
        if (fromUI) return {};
        const pageNo = Number(url.searchParams.get('page_no'));
        assert.deepEqual(Object.fromEntries(url.searchParams), { ...params, ...dates(target), page_no: String(pageNo) });
        pages.push(pageNo);
        return apiProducts(board, pageNo);
    });
    const result = await collectRanking({ page, target, signal: AbortSignal.timeout(7000) });
    assert.deepEqual(failures, []);
    assert.deepEqual(actions, ['商品榜单']);
    assert.deepEqual(pages, [1, 2]);
    assert.equal(result.rows.length, 11);
});

for (const [board, path] of Object.entries(productPaths)) {
    test('商品' + board + '使用对应的接口、筛选和分页，忽略其他来源', async t => {
        const target = rankTarget({ kind: 'product', board, period: board === '总榜' ? '实时' : '近7天' });
        const params = {
            ...dates(target), industry_id: '16', category_id: '1000000957,1000000961',
            page_size: '10', page_no: '1', activity_id: '', brand_type: '-1', price_bin: '不限', search_info: '',
            ...board === '搜索榜' ? { content_type: '0', source_biz_type: '1' } : { rank_data_type: '1' }
        };
        const wrong = board === '搜索榜' ? { source_biz_type: '2' } : { rank_data_type: '2' };
        const spoof = path + '?' + new URLSearchParams({ ...params, ...wrong, fixture: 'PRIVATE' });
        const html = fixture(true, path, params) + '<script>' +
            'document.querySelector("#' + (target.period === '实时' ? 'boards' : 'dates') + '").onclick = async () => {' +
            'await get(' + JSON.stringify(spoof) + '); await loadRank() }</script>';
        const replayed = [];
        const { page, actions, failures } = await offlinePage(t, html, (url, fromUI) => {
            assert.equal(url.pathname, path);
            if (url.searchParams.has('fixture')) return {};
            if (!fromUI) replayed.push(Number(url.searchParams.get('page_no')));
            return apiProducts(board, Number(url.searchParams.get('page_no')));
        });
        const result = await collectRanking({ page, target, signal: AbortSignal.timeout(7500) });
        assert.deepEqual(failures, []);
        assert.deepEqual(actions, ['商品榜单', board, ...(target.period === '实时' ? [] : [target.period])]);
        assert.deepEqual(replayed, [2]);
        assert.deepEqual(result.rows.at(-1).values.slice(0, 2), [board + '11', '11']);
    });
}
