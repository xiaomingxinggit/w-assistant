const { setTimeout: delay } = require('node:timers/promises');
const { ReportError } = require('../qianchuan-browser/network');
const { decodeRankPage, observedTarget, rankingCategory, matchesAccount } = require('./report');
const { collectProductTable, previousTable } = require('./product-table');

const origin = 'https://compass.jinritemai.com';
const accountPath = '/ecomauth/loginv1/get_account_info';
const productRanges = {
    总榜: 'multi_product_rank', 商品卡榜: 'multi_product_rank',
    搜索榜: 'search_product_rank', 直播榜: 'multi_product_live_rank',
    达人带货榜: 'product_rank_author', 退后购买榜: 'product_refund_rank'
};
const productSources = {
    总榜: { path: 'product/product_rank/market_hot_sale', filters: { rank_data_type: '1' } },
    搜索榜: { path: 'mall/product_rank/search', filters: { content_type: '0', source_biz_type: '1' } },
    直播榜: { path: 'product/product_rank/live_product', filters: { rank_data_type: '1' } },
    商品卡榜: {
        path: 'mall/product_rank/product_card_hot_v2',
        filters: { rank_data_type: '1', sort_field: 'pay_amt', is_asc: 'false', top_myshop: 'false' }
    }
};
const messages = {
    login: '未能确认罗盘账户，请在 Chrome 登录抖店后重试',
    outside: '当前罗盘账户与授权店铺不符，请在 Chrome 确认登录店铺',
    route: '无法从商品卡菜单打开指定榜单，请检查店铺权限和页面入口',
    category: '未能确认三级类目「' + rankingCategory + '」',
    period: '未能确认榜单和所选周期，请检查页面筛选条件',
    response: '未收到匹配榜单、日期和类目的有效响应，请检查罗盘页面',
    changed: '采集期间罗盘店铺发生变化，请重新采集',
    data: '榜单数据、表头或分页异常，未保存本次结果'
};

function dateFields({ from, to, dateType }) {
    const day = value => value.replaceAll('-', '/') + ' 00:00:00';
    return { begin_date: day(from), end_date: day(to), date_type: dateType };
}

function matchesRank(url, target, pageNo) {
    const product = target.kind === 'product';
    if (product && !Object.hasOwn(productSources, target.board)) return false;
    const source = product && productSources[target.board];
    const path = product ? source.path : 'mall/market/shop_rank';
    if (url.origin !== origin || url.pathname !== '/compass_api/shop/' + path) return false;
    const params = url.searchParams;
    const required = {
        ...dateFields(target), page_no: String(pageNo), page_size: product ? '10' : '20', industry_id: '16', activity_id: '',
        ...product ? {
            category_id: '1000000957,1000000961', brand_type: '-1',
            price_bin: params.get('price_bin') === '不限' ? '不限' : '', search_info: '', ...source.filters
        } : {
            category_id: '1000000961', rank_type: '0', content_type: '3', brand_type: '0',
            is_activity: 'false', pay_amt_lower: '-1', pay_amt_upper: '-1'
        }
    };
    return Object.entries(required).every(([key, value]) => params.getAll(key).length === 1 && params.get(key) === value);
}

function templatePeriod(url, target) {
    const params = url.searchParams;
    const observed = observedTarget(target, params.get('date_type'), params.get('end_date'));
    return observed && matchesRank(url, observed, 1) ? observed.period : null;
}

async function readPage({ href, path }) {
    if (new URL(href).origin !== location.origin || location.pathname !== path) return null;
    const response = await fetch(href, {
        method: 'GET', mode: 'same-origin', credentials: 'same-origin',
        redirect: 'error', signal: AbortSignal.timeout(25000)
    });
    return response.status === 200 ? response.json() : null;
}

async function responseBody(request) {
    try {
        const response = await request.response();
        if (response?.status() === 200) return await response.json();
    } catch {}
    return null;
}

async function collectRanking({ page, target, signal, progress = () => {}, onRange = () => {} }, shopIdHashes) {
    const product = target.kind === 'product';
    const pageSize = product ? 10 : 20;
    const path = '/shop/chance/merchandise-' + (product ? 'product' : 'shop') + '-rank';
    const board = product ? target.board : '总榜';
    const useTable = product && !Object.hasOwn(productSources, board);
    const rangeType = product ? productRanges[board] : 'market_shop_rank_abnormal_gmv';
    const header = page.locator('#compass-shop-header .ecom-dropdown-trigger');
    const category = page.locator('.aurora-cascader:visible');
    const selected = page.locator('.aurora-tabs-tab-active:visible');
    const dateTabs = page.locator('.aurora-tabs-tab:visible').filter({ hasText: /^\s*(实时|近\d+天)\s*$/ });
    const pendingTables = new Set();
    const requestEnded = request => pendingTables.delete(request);
    const captcha = page.locator('#captcha_container:visible, iframe[src*="captcha"]:visible').first();
    const text = (control, name) => control.getByText(name, { exact: true });
    const active = name => selected.filter({ hasText: new RegExp('^\\s*' + name + '\\s*$') });
    const verification = new Error();
    let stage = 'login', shop, shown, source, watching, previous, maxDate;
    let accountFailure, pendingAccounts = 0;

    function checkOpen() {
        signal?.throwIfAborted();
        if (page.isClosed()) throw new ReportError('罗盘标签页已关闭或扩展连接已断开');
        if (accountFailure) throw new ReportError(accountFailure);
    }

    async function ready() {
        checkOpen();
        if (await captcha.isVisible()) throw verification;
    }

    async function confirmResponse(body) {
        if (body?.st === 0) return;
        // 失败响应可能早于页面挂载验证码。成功、数据异常和筛选不匹配都无需额外等候。
        const deadline = Date.now() + 600;
        do {
            await delay(75, null, { signal });
            await ready();
        } while (Date.now() < deadline);
        if (body?.st === 100008 && stage === 'response') {
            throw new ReportError('罗盘未返回所选日期的榜单，请稍后重试');
        }
        throw new ReportError(messages[stage]);
    }

    async function withVerification(action) {
        for (;;) {
            try {
                await ready();
                return await action();
            } catch (error) {
                checkOpen();
                if (error !== verification && !await captcha.isVisible()) throw error;
                progress('遇到滑块验证码，请在 Chrome 完成罗盘验证', true);
                while (await captcha.isVisible()) {
                    checkOpen();
                    await delay(300, null, { signal });
                }
                checkOpen();
                progress('正在重新核对罗盘店铺和榜单', false);
            }
        }
    }

    async function visible(control) {
        const deadline = Date.now() + 30000;
        for (;;) {
            await ready();
            if (await control.isVisible()) return;
            if (Date.now() >= deadline) throw new ReportError(messages[stage]);
            await delay(150, null, { signal });
        }
    }

    async function click(control) {
        await visible(control);
        await control.click({ timeout: 10000 });
    }

    async function capture(request) {
        if (signal?.aborted) return;
        let url;
        try {
            if (request.frame() !== page.mainFrame() || request.redirectedFrom?.()) return;
            url = new URL(request.url());
            if (url.origin !== origin || url.username || url.password || new URL(page.url()).origin !== origin) return;
        } catch { return; }
        if (useTable && url.pathname.startsWith('/compass_api/shop/') && url.pathname.includes('rank')) {
            pendingTables.add(request);
        }
        if (request.method() !== 'GET') return;
        if (target.period !== '实时' && rangeType && url.pathname === '/compass_api/config_center/data_range_v2' &&
            url.searchParams.get('path') === path && url.searchParams.get('data_type') === rangeType) {
            const response = await responseBody(request);
            const seconds = response?.data?.max_date;
            if (response?.st === 0 && Number.isSafeInteger(seconds) && seconds > 0 && seconds < 1e10) {
                maxDate = new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 10);
            }
            return;
        }
        const current = watching && !watching.url && watching.match(url) ? watching : null;
        if (current) current.url = url;
        if (url.pathname !== accountPath) {
            if (current) current.body = await responseBody(request);
            else if (watching?.allowFallback && !watching.url && !watching.template) {
                const period = templatePeriod(url, target);
                if (period) {
                    const template = watching.template = { url, period };
                    template.body = await responseBody(request);
                    template.ok = template.body?.st === 0;
                }
            }
            return;
        }

        // 页面可能并发刷新账户，且后发的账户响应可能先于首个登录响应返回。
        if (pendingAccounts >= 32) {
            accountFailure = messages.login;
            return;
        }
        pendingAccounts++;
        const body = await responseBody(request);
        pendingAccounts--;
        if (current) current.body = body;
        if (body?.st !== 0) {
            if (!current) accountFailure = messages.login;
            return;
        }
        const name = body.data?.account_name;
        if (!matchesAccount(name, body.data?.account_id, shopIdHashes)) {
            accountFailure = shop ? messages.changed : messages.outside;
        } else if (shop && shop !== name) accountFailure = messages.changed;
        else shop = name;
    }

    async function observe(match, action, allowFallback = false) {
        const current = watching = { match, allowFallback };
        try {
            await action();
            const start = Date.now();
            for (;;) {
                await ready();
                const { url, body } = current;
                if (body !== undefined) {
                    await confirmResponse(body);
                    return { url, body };
                }
                if (!url && current.template?.ok) return { ...current.template, replay: true };
                // 页面缓存可能不发请求。已发出的慢请求或失败请求不能用备用周期替代。
                const elapsed = Date.now() - start;
                if (allowFallback && !url && elapsed >= 2600 && (!current.template || current.template.ok === false)) return null;
                if (elapsed >= 30000) throw new ReportError(messages[stage]);
                await delay(150, null, { signal });
            }
        } finally {
            watching = null;
        }
    }

    async function confirmShop(expectedPath) {
        await ready();
        const current = new URL(page.url());
        if (current.origin !== origin || current.pathname !== expectedPath) throw new ReportError(messages.route);
        if (!await text(header, shop).isVisible()) throw new ReportError(messages.changed);
    }

    async function categoryMatches() {
        const value = await category.innerText({ timeout: 3000 });
        return value.replace(/\s/g, '') === rankingCategory.replace(/\s/g, '');
    }

    async function confirmFilters() {
        await confirmShop(path);
        if (!await categoryMatches()) throw new ReportError(messages.category);
        if (!await active(board).isVisible() || (shown ? !await active(shown).isVisible() : await dateTabs.count())) {
            throw new ReportError(messages.period);
        }
        await ready();
    }

    async function beforeFilterChange() {
        if (useTable) previous = await previousTable(page) ?? previous;
    }

    async function choosePeriod(name) {
        stage = 'period';
        if (!await active(name).isVisible()) {
            if (board === '实时爆品挖掘榜' && !await dateTabs.count()) {
                shown = null;
                return;
            }
            await beforeFilterChange();
            await click(text(page.locator('.aurora-tabs-tab:visible'), name));
            await visible(active(name));
        }
        shown = name;
        stage = 'response';
    }

    async function openBoard() {
        stage = 'route';
        const menu = header.filter({ hasText: /^\s*商品卡\s*$/ }).first();
        await visible(menu);
        await menu.hover({ timeout: 10000 });
        await click(text(page.locator('#compass-shop-header .ecom-dropdown:visible'), product ? '商品榜单' : '商家榜单'));
        if (product && !await active(board).isVisible()) {
            const requested = page.locator('.aurora-tabs-tab:visible').filter({ hasText: new RegExp('^\\s*' + board + '\\s*$') });
            await visible(requested);
            if (!await active(board).isVisible()) {
                await beforeFilterChange();
                await click(requested);
            }
        }
        await visible(active(board));
        await visible(category);
        await confirmShop(path);
        stage = 'category';
        if (!await categoryMatches()) {
            await beforeFilterChange();
            await click(category);
            const menus = page.locator('.aurora-cascader-menu:visible');
            for (const [i, name] of rankingCategory.split(' / ').entries()) {
                const option = text(menus.nth(i), name);
                if (i < 2) {
                    await visible(option);
                    await option.hover({ timeout: 8000 });
                } else await click(option);
            }
            await ready();
            if (await menus.count()) await page.keyboard.press('Escape');
            if (!await categoryMatches()) throw new ReportError(messages.category);
        }
        // 刚打开的榜单可能先渲染控件、后发起首屏查询。
        if (watching?.allowFallback && !await active(target.period).isVisible()) {
            const deadline = Date.now() + 500;
            while (!watching.url && !watching.template && Date.now() < deadline) {
                await delay(50, null, { signal });
                await ready();
            }
        }
        const template = watching?.template;
        if (template && !watching.url && template.ok !== false && await active(template.period).isVisible()) {
            shown = template.period;
            stage = 'response';
            return;
        }
        await choosePeriod(target.period);
    }

    async function enter() {
        stage = 'login';
        progress('正在核对罗盘店铺');
        await page.bringToFront();
        await observe(url => url.pathname === accountPath,
            () => page.goto(origin + '/shop', { waitUntil: 'domcontentloaded', timeout: 25000 }));
        checkOpen();
        await visible(text(header, shop));
        await confirmShop('/shop');
        progress('正在打开' + (product ? board : '商家榜单'));
    }

    function usePublishedDates(url) {
        if (target.period === '实时') return;
        // 凌晨离线榜可能尚未发布昨日数据。若范围接口被缓存，只接受该榜有效快捷周期内的一天延迟。
        let end = maxDate;
        if (!end && url && url.searchParams.get('date_type') !== '1') {
            const day = url.searchParams.get('end_date').slice(0, 10).replaceAll('/', '-');
            if (Date.parse(target.to) - Date.parse(day) === 86400000) end = day;
        }
        if (!end || end >= target.to) return;
        const adjusted = observedTarget(target, target.dateType, end.replaceAll('-', '/') + ' 00:00:00');
        if (!adjusted) return;
        target = adjusted;
        onRange({ from: target.from, to: target.to });
    }

    async function firstPage() {
        await enter();
        const direct = await observe(url => matchesRank(url, target, 1), openBoard, true);
        await confirmFilters();
        if (direct && !direct.replay) {
            source = direct.url;
            return direct.body;
        }
        let template = direct;
        if (!template) {
            const period = target.period === '近1天' ? '近7天' : '近1天';
            progress('正在切换到' + period + '获取榜单请求');
            template = await observe(url => templatePeriod(url, target) === period, () => choosePeriod(period));
        }
        usePublishedDates(template.url);
        if (matchesRank(template.url, target, 1)) {
            source = template.url;
            return template.body;
        }
        progress('正在重放' + target.period + '榜单请求');
        source = new URL(template.url);
        for (const [key, value] of Object.entries(dateFields(target))) source.searchParams.set(key, value);
        return replay(1);
    }

    async function replay(pageNo) {
        stage = 'response';
        await confirmFilters();
        const url = new URL(source);
        url.searchParams.set('page_no', String(pageNo));
        if (!matchesRank(url, target, pageNo)) throw new ReportError(messages.response);
        const body = await page.evaluate(readPage, { href: url.href, path }).catch(() => null);
        await confirmFilters();
        await confirmResponse(body);
        return body;
    }

    async function collectPages() {
        const rows = [], ids = new Set();
        let first, firstSchema;
        for (let pageNo = 1; !first || rows.length < first.total; pageNo++) {
            const body = await withVerification(pageNo === 1 ? firstPage : () => replay(pageNo));
            checkOpen();
            stage = 'data';
            const part = decodeRankPage(target.kind, body, pageNo, pageSize, target.board);
            const keys = board === '商品卡榜' ? body.data.data_head.map(metric => metric.index_name) : [];
            const schema = JSON.stringify([part.columns, keys]);
            first ??= part;
            firstSchema ??= schema;
            if (part.total !== first.total || schema !== firstSchema) {
                throw new ReportError(messages.data);
            }
            for (const row of part.rows) {
                const id = row.values[1];
                if (!id || ids.has(id)) throw new ReportError('榜单出现重复 ID，未保存本次结果');
                ids.add(id);
                rows.push(row);
            }
            progress('第 ' + pageNo + '/' + Math.ceil(first.total / pageSize) + ' 页 已采集 ' + rows.length + '/' + first.total + ' 条');
        }
        if (rows.length !== first.total) throw new ReportError(messages.data);
        return { columns: first.columns, rows };
    }

    async function collectVisibleBoard() {
        previous = null;
        await enter();
        await openBoard();
        usePublishedDates();
        stage = 'data';
        return collectProductTable({ page, target, progress, signal, confirmFilters, previous, pendingTables });
    }

    page.on('request', capture);
    if (useTable) {
        page.on('requestfinished', requestEnded);
        page.on('requestfailed', requestEnded);
    }
    try {
        const result = useTable ? await withVerification(collectVisibleBoard) : await collectPages();
        const deadline = Date.now() + 5000;
        while (pendingAccounts) {
            checkOpen();
            if (Date.now() >= deadline) throw new ReportError(messages.login);
            await delay(50, null, { signal });
            if (!pendingAccounts) await withVerification(confirmFilters);
        }
        checkOpen();
        return { shop, ...result };
    } catch (error) {
        checkOpen();
        if (error instanceof ReportError) throw error;
        throw new ReportError(messages[stage]);
    } finally {
        page.off('request', capture);
        if (useTable) {
            page.off('requestfinished', requestEnded);
            page.off('requestfailed', requestEnded);
        }
    }
}

module.exports = { collectRanking, matchesRank };
