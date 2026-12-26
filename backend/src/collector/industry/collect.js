const { setTimeout: delay } = require('node:timers/promises');
const { ReportError } = require('../qianchuan-browser/network');
const { decodeRankPage, observedTarget, rankingCategory, matchesAccount } = require('./report');
const { collectProductTable, previousTable } = require('./product-table');
const { watchNoticeOverlays } = require('../notice-overlays');
const { installPointer, pointAt } = require('../automation-pointer');

const origin = 'https://compass.jinritemai.com';
const accountPath = '/ecomauth/loginv1/get_account_info';
const retryDelays = [500, 1000, 2000];
class RankLoadError extends ReportError {}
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
const reportMessages = {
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
            category_id: '1000000961', rank_type: '0', content_type: '0', brand_type: '0',
            is_activity: 'false', pay_amt_lower: '-1', pay_amt_upper: '-1'
        }
    };
    return Object.entries(required).every(([key, value]) => params.getAll(key).length === 1 && params.get(key) === value);
}

function templatePeriod(url, target) {
    const params = url.searchParams;
    const observed = observedTarget(target, params.get('date_type'), params.get('end_date'));
    // 商家榜默认打开商品卡。它只能提供请求模板，不能当作不限载体的榜单。
    if (target.kind === 'merchant' && params.get('content_type') === '3' && params.getAll('content_type').length === 1) {
        url = new URL(url);
        url.searchParams.set('content_type', '0');
    }
    return observed && matchesRank(url, observed, 1) ? observed.period : null;
}

async function readPage({ href, path }) {
    if (new URL(href).origin !== location.origin || location.pathname !== path) return { status: 400 };
    const response = await fetch(href, {
        method: 'GET', mode: 'same-origin', credentials: 'same-origin',
        redirect: 'error', signal: AbortSignal.timeout(25000)
    });
    return { status: response.status, body: response.status === 200 ? await response.json() : null };
}

async function responseResult(request) {
    try {
        const response = await request.response();
        const status = response?.status() ?? 0;
        return { status, body: status === 200 ? await response.json() : null };
    } catch {}
    return { status: 0, body: null };
}

async function collectRanking({ page, target, signal, progress = () => {}, onRange = () => {}, expectedShop }, shopIdHashes) {
    const messages = expectedShop ? { ...reportMessages,
        login: '未能确认罗盘账户，请在内置浏览器中登录抖店后重试',
        outside: '当前罗盘账户与目标店铺不符，请登录 ' + expectedShop
    } : reportMessages;
    const product = target.kind === 'product';
    const pageSize = product ? 10 : 20;
    const path = '/shop/chance/merchandise-' + (product ? 'product' : 'shop') + '-rank';
    const board = product ? target.board : '总榜';
    const alternate = target.period === '近1天' ? '近7天' : '近1天';
    const useTable = product && !Object.hasOwn(productSources, board);
    const rangeType = product ? productRanges[board] : 'market_shop_rank_abnormal_gmv';
    const header = page.locator('#compass-shop-header .ecom-dropdown-trigger');
    const category = page.locator('.aurora-cascader:visible');
    const selected = page.locator('.aurora-tabs-tab-active:visible');
    const dateTabs = page.locator('.aurora-tabs-tab:visible').filter({ hasText: /^\s*(实时|近\d+天)\s*$/ });
    const pendingTables = new Set();
    const requestEnded = request => pendingTables.delete(request);
    const captcha = page.locator('#captcha_container:visible, iframe[src*="captcha"]:visible').first();
    const refresh = page.locator('.aurora-table-wrapper, .ant-table-wrapper, .aurora-table, .ant-table, table')
        .getByText(/^\s*加载失败\s*刷新\s*$/).getByText('刷新', { exact: true }).filter({ visible: true });
    const canRefresh = async () => await refresh.count() === 1;
    const retries = new Map();
    const text = (control, name) => control.getByText(name, { exact: true });
    const active = name => selected.filter({ hasText: new RegExp('^\\s*' + name + '\\s*$') });
    const verification = new Error();
    let stage = 'login', shop, shown, source, watching, previous, maxDate;
    let accountFailure, pendingAccounts = 0;

    function checkOpen() {
        signal?.throwIfAborted();
        if (page.isClosed()) throw new ReportError(expectedShop ? '罗盘标签页已关闭' : '罗盘标签页已关闭或扩展连接已断开');
        if (accountFailure) throw new ReportError(accountFailure);
    }

    async function ready() {
        checkOpen();
        if (await captcha.isVisible()) throw verification;
    }

    async function confirmResponse({ body, status, failedAt = Date.now() }, templateOnly = false) {
        if (body?.st === 0) return body;
        // 失败响应可能早于页面挂载验证码。
        while (Date.now() - failedAt < 600) {
            await delay(75, null, { signal });
            await ready();
        }
        if (stage !== 'response') throw new ReportError(messages[stage]);
        if (!templateOnly && body?.st === 100008) {
            throw new ReportError('罗盘未返回所选日期的榜单，请稍后重试');
        }
        if ([401, 403].includes(status) || [401, 403].includes(body?.st) || /登录|无权限|未授权|没有权限/.test(body?.msg)) {
            throw new ReportError(expectedShop ? '请在内置浏览器检查罗盘登录和榜单权限' : '请在 Chrome 检查罗盘登录和榜单权限');
        }
        if (status && status !== 200 && status < 500 && ![408, 429].includes(status)) throw new ReportError(messages.response);
        if (!templateOnly) throw new RankLoadError(messages.response);
    }

    async function waitToRetry(pageNo, period) {
        await ready();
        const count = retries.get(pageNo) ?? 0;
        if (count >= retryDelays.length) {
            throw new ReportError('第 ' + pageNo + ' 页加载失败，已重试 ' + count + ' 次，请稍后再试');
        }
        retries.set(pageNo, count + 1);
        const message = period ? '未监听到榜单请求，正在切换到' + period : '第 ' + pageNo + ' 页加载失败，正在';
        progress(message + '重试 ' + (count + 1) + '/' + retryDelays.length);
        await delay(retryDelays[count], null, { signal });
        await ready();
    }

    async function retryTable(pageNo, idle) {
        const failed = await canRefresh();
        const switchPeriod = pageNo === 1 && (idle || failed) && board !== '实时爆品挖掘榜' &&
            await text(page.locator('.aurora-tabs-tab:visible'), alternate).isVisible();
        if (!switchPeriod && !failed) return false;
        await waitToRetry(pageNo);
        await confirmFilters();
        if (pendingTables.size) return false;
        if (switchPeriod) {
            // 表格榜读取可见行，必须切回原周期再读。
            await choosePeriod(alternate);
            await confirmFilters();
            await choosePeriod(target.period);
            await confirmFilters();
            stage = 'data';
        } else if (await canRefresh()) await click(refresh);
        return true;
    }

    async function withVerification(action) {
        for (;;) {
            try {
                await ready();
                return await action();
            } catch (error) {
                checkOpen();
                if (error !== verification && !await captcha.isVisible()) throw error;
                if (expectedShop) progress('请在内置浏览器完成罗盘验证', true, page);
                else progress('遇到滑块验证码，请在 Chrome 完成罗盘验证', true);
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

    async function point(control, timeout) {
        await visible(control);
        await pointAt(page, control, timeout);
        await ready();
    }

    async function click(control) {
        await point(control);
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
            const { body: response } = await responseResult(request);
            const seconds = response?.data?.max_date;
            if (response?.st === 0 && Number.isSafeInteger(seconds) && seconds > 0 && seconds < 1e10) {
                maxDate = new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 10);
            }
            return;
        }
        if (url.pathname !== accountPath) {
            const current = watching;
            if (!current) return;
            const direct = current.match(url);
            const period = !direct && current.allowFallback && templatePeriod(url, target);
            if (!direct && !period) return;
            const slot = direct ? 'direct' : 'template';
            if (current[slot]?.ok) return;
            const entry = current[slot] = { url, period };
            current.pending[slot]++;
            const result = await responseResult(request);
            current.pending[slot]--;
            if (watching !== current || current[slot]?.ok) return;
            Object.assign(entry, result, { ok: result.body?.st === 0 });
            if (entry.ok) current[slot] = entry;
            else entry.failedAt = Date.now();
            return;
        }

        const current = watching && !watching.url && watching.match(url) ? watching : null;
        const login = current && expectedShop && stage === 'login';
        if (current && !login) current.url = url;
        // 页面可能并发刷新账户，且后发的账户响应可能先于首个登录响应返回。
        if (pendingAccounts >= 32) {
            accountFailure = messages.login;
            return;
        }
        pendingAccounts++;
        const { body } = await responseResult(request);
        pendingAccounts--;
        if (login && body?.st !== 0) {
            current.loginRequired = true;
            return;
        }
        if (current && current.body === undefined) Object.assign(current, { url, body });
        if (body?.st !== 0) {
            if (!current) accountFailure = messages.login;
            return;
        }
        const name = body.data?.account_name;
        if ((expectedShop && name !== expectedShop) || !matchesAccount(name, body.data?.account_id, shopIdHashes)) {
            accountFailure = shop ? messages.changed : messages.outside;
        } else if (shop && shop !== name) accountFailure = messages.changed;
        else shop = name;
    }

    async function observe(match, action, allowFallback = false) {
        const current = watching = { match, allowFallback, pending: { direct: 0, template: 0 } };
        try {
            await action();
            const start = Date.now();
            const login = expectedShop && stage === 'login';
            let prompted = false;
            for (;;) {
                await ready();
                const { url, body } = current;
                if (body !== undefined) {
                    await confirmResponse({ body });
                    if (prompted) progress('正在重新核对罗盘店铺', false);
                    return { url, body };
                }
                // 给页面自行补发的请求留出时间，成功响应必须与自己的 URL 一起使用。
                const elapsed = Date.now() - start;
                if (login && !prompted && (current.loginRequired || elapsed > 4000 || new URL(page.url()).origin !== origin)) {
                    prompted = true;
                    progress('请在内置浏览器登录 ' + expectedShop, true, page);
                }
                const slot = current.direct ? 'direct' : 'template';
                const entry = current[slot];
                if (entry) {
                    if (entry.ok || elapsed >= 30000 || (!current.pending[slot] && Date.now() - entry.failedAt >= 600)) return entry;
                } else if (allowFallback && (elapsed >= 2600 || (elapsed >= 600 && await canRefresh()))) {
                    throw new RankLoadError(messages.response);
                }
                if (elapsed >= (login ? 180000 : 30000)) {
                    throw new ReportError(messages[stage]);
                }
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
        await point(menu);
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
                    await point(option, 8000);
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
            while (!watching.direct && !watching.template && Date.now() < deadline) {
                await delay(50, null, { signal });
                await ready();
            }
        }
        const template = watching?.template;
        if (template && !watching.direct && await active(template.period).isVisible()) {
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

    async function firstPage(period) {
        source = null;
        let action = openBoard;
        if (period) {
            await confirmFilters();
            action = () => choosePeriod(period);
        } else await enter();
        const template = await observe(url => matchesRank(url, target, 1), action, true);
        await confirmFilters();
        usePublishedDates(template.ok ? template.url : null);
        source = new URL(template.url);
        if (matchesRank(source, target, 1)) return confirmResponse(template);
        for (const [key, value] of Object.entries(dateFields(target))) source.searchParams.set(key, value);
        if (!product) source.searchParams.set('content_type', '0');
        if (!template.ok) await confirmResponse(template, true);
        progress('正在重放' + target.period + '榜单请求');
        return replay(1);
    }

    async function replay(pageNo) {
        stage = 'response';
        await confirmFilters();
        const url = new URL(source);
        url.searchParams.set('page_no', String(pageNo));
        if (!matchesRank(url, target, pageNo)) throw new ReportError(messages.response);
        const result = await page.evaluate(readPage, { href: url.href, path }).catch(() => ({ status: 0 }));
        await confirmFilters();
        return confirmResponse(result);
    }

    async function loadPage(pageNo) {
        return withVerification(async () => {
            let load = pageNo === 1 ? firstPage : () => replay(pageNo);
            for (;;) {
                try {
                    return await load();
                } catch (error) {
                    if (!(error instanceof RankLoadError)) throw error;
                    const period = !source && (shown === target.period ? alternate : target.period);
                    await waitToRetry(pageNo, period);
                    load = source ? () => replay(pageNo) : () => firstPage(period);
                }
            }
        });
    }

    async function collectPages() {
        const rows = [], ids = new Set();
        let first, firstSchema;
        for (let pageNo = 1; !first || rows.length < first.total; pageNo++) {
            const body = await loadPage(pageNo);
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
        return collectProductTable({ page, target, progress, signal, confirmFilters, previous, pendingTables, retryTable });
    }

    page.on('request', capture);
    if (useTable) {
        page.on('requestfinished', requestEnded);
        page.on('requestfailed', requestEnded);
    }
    try {
        await page.addInitScript(watchNoticeOverlays);
        await page.addInitScript(installPointer);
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
