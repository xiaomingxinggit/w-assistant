const { setTimeout: delay } = require('node:timers/promises');
const { ReportError } = require('../qianchuan-browser/network');
const { sessionMetrics, productMetrics, eligible, parseRoom, groups } = require('./report');

const overview = '/compass_api/shop/live/live_overview/';
const screen = '/compass_api/shop/live/live_screen/';
const productsPath = '/compass_api/content_live/shop/live_screen/product_list_after_live';

async function fetchReport({ endpoint, params, shop }) {
    const visible = el => el.getClientRects().length && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const verify = () => [...document.querySelectorAll('#captcha_container, iframe[src*="captcha"]')].some(visible);
    const same = () => location.origin === 'https://compass.jinritemai.com' &&
        /^\/shop\/live-overview\/?$/.test(location.pathname) &&
        [...document.querySelectorAll('#compass-shop-header [class*="userName-"], #compass-shop-header .ecom-dropdown-trigger')]
            .some(el => visible(el) && el.innerText.trim() === shop);
    if (verify()) return { verification: true };
    if (!same()) return { wrongShop: true };
    const url = new URL(endpoint, location.origin);
    url.search = new URLSearchParams(params);
    const response = await fetch(url, {
        method: 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(24000)
    });
    const body = await response.json().catch(() => null);
    if (verify() || response.headers.has('x-vc-bdturing-parameters')) return { verification: true };
    if (!same()) return { wrongShop: true };
    return { status: response.status, st: body?.st, data: body?.data };
}

function reader({ page, shop, signal, verification, progress = () => {}, interval = 400 }) {
    const captcha = page.locator('#captcha_container:visible, iframe[src*="captcha"]:visible').first();
    function check() {
        signal?.throwIfAborted();
        if (page.isClosed()) throw new ReportError('罗盘页面已关闭，请继续采集。');
    }
    async function waitForUser(visible) {
        progress('请完成罗盘验证', { waitingForVerification: true });
        if (verification) verification(true);
        else await page.bringToFront().catch(() => {});
        for (let i = 0; !visible && i < 15; i++) {
            check();
            await delay(300, null, { signal });
            visible = await captcha.isVisible();
        }
        if (!visible) throw new ReportError('罗盘需要验证，请在该店页面登录验证后继续。');
        while (await captcha.isVisible()) {
            check();
            await delay(300, null, { signal });
        }
        check();
        verification?.(false);
        progress('正在重新核对罗盘店铺', { waitingForVerification: false });
    }
    return async (endpoint, params) => {
        let retries = 0;
        for (;;) {
            check();
            if (await captcha.isVisible()) await waitForUser(true);
            let result;
            try { result = await page.evaluate(fetchReport, { endpoint, params, shop }); }
            catch { check(); }
            check();
            const visible = await captcha.isVisible();
            if (visible || result?.verification) {
                await waitForUser(visible);
                continue;
            }
            if (result?.wrongShop) throw new ReportError('罗盘页面或店铺已变化，请重新核对后继续。');
            if (result?.status === 200 && result.st === 0 && result.data) {
                if (interval) await delay(interval, null, { signal });
                return result.data;
            }
            if ((!result || result.status === 429 || result.status >= 500) && retries++ < 2) {
                progress('罗盘响应较慢，正在重试', {});
                await delay(1500 * retries, null, { signal });
                continue;
            }
            const code = Number.isInteger(result?.st) ? '（' + result.st + '）' : '';
            throw new ReportError('罗盘未返回完整报表' + code + '，请检查店铺权限或登录后继续。');
        }
    };
}

function pageInfo(info, list, page, state) {
    if (!Number.isSafeInteger(info?.total) || info.total < 0 || info.page_no !== page ||
        !Number.isSafeInteger(info.page_size) || info.page_size < 1 || !Array.isArray(list) ||
        (state && (info.total !== state.total || info.page_size !== state.page_size)) ||
        list.length !== Math.min(info.page_size, info.total - (page - 1) * info.page_size)) {
        throw new ReportError('罗盘场次或商品分页不完整，请重试。');
    }
    return info;
}

async function overviewRows(read, route, module, query) {
    const rows = [];
    let state;
    for (let page = 1; ; page++) {
        const params = page === 1 ? query : { ...query, page_no: String(page) };
        const data = await read(overview + route, params);
        const table = data?.module_data?.[module]?.compass_general_table_value;
        const items = table?.data || [];
        state = pageInfo(table?.page_result, items, page, state);
        rows.push(...items.map(row => row.cell_info));
        if (rows.length >= state.total) return rows;
    }
}

async function inventory(shop, days, read, progress) {
    progress('正在核对自营账号', { phase: 'listing', days: days.length, checkedDays: 0 });
    const authors = await overviewRows(read, 'author_list_v2', 'author_data', { account_type: '1' });
    const matches = authors.map(cell => cell?.author_info?.author).filter(a => a?.nick_name === shop);
    if (matches.length !== 1 || typeof matches[0].author_id !== 'string' || !/^\d+$/.test(matches[0].author_id)) {
        throw new ReportError('无法唯一匹配该店自营账号，请核对罗盘登录。');
    }
    const author_id = matches[0].author_id;
    const found = new Map();
    for (const [index, date] of days.entries()) {
        progress(date + '  查找场次 ' + index + '/' + days.length + ' 天', { date, checkedDays: index });
        const midnight = date.replaceAll('-', '/') + ' 00:00:00';
        const cells = await overviewRows(read, 'live_room_detail_v2', 'shop_live_list_room_detail', {
            date_type: '2', begin_date: midnight, end_date: midnight, a_type: '0', author_id, activity_id: '',
            index_selected: 'pay_amt,watch_cnt,pay_cnt', page_size: '10', page_no: '1'
        });
        const seen = new Set();
        for (const cell of cells) {
            const entry = eligible(cell, date, shop, author_id);
            const id = cell.room.room.live_room_id;
            if (seen.has(id)) throw new ReportError('同一开播日的场次分页重复，请重试。');
            seen.add(id);
            if (!entry) continue;
            const existing = found.get(id);
            if (existing && (existing.room.live_start_ts !== entry.room.live_start_ts ||
                existing.room.live_end_ts !== entry.room.live_end_ts || existing.activity !== entry.activity)) {
                throw new ReportError('同一场次的时间或活动标记发生变化，请重试。');
            }
            found.set(id, entry);
        }
        progress(date + '  已检查 ' + (index + 1) + '/' + days.length + ' 天', {
            date, checkedDays: index + 1, total: found.size
        });
    }
    return [...found.values()].sort((a, b) => a.room.live_start_ts - b.room.live_start_ts);
}

async function collectRoom(shop, entry, read, show) {
    const room_id = entry.room.live_room_id;
    show('核对场次');
    const base = await read(screen + 'live_base_info', { room_id });
    if (!base?.is_self || base.nickname !== shop || base.live_status !== 4) throw new ReportError('请核对罗盘场次与自营账号。');
    const core = [], products = [];
    const fields = groups(sessionMetrics, 12, entry.activity);
    for (const [index, keys] of fields.entries()) {
        show('场次指标 ' + (index + 1) + '/' + fields.length);
        core.push(await read(screen + 'core_data', {
            room_id, version: 'qc', is_activity_room: String(entry.activity), index_selected: keys.join(',')
        }));
    }
    const columns = groups(productMetrics, 6);
    for (const [index, keys] of columns.entries()) {
        let state;
        for (let page = 1; ; page++) {
            show('商品指标 ' + (index + 1) + '/' + columns.length + (page === 1 ? '' : ' 第' + page + '页'));
            const part = await read(productsPath, {
                room_id, data_range: '0', index_selected: keys.join(','), page_size: '50', page_no: String(page)
            });
            state = pageInfo(part?.page_result, part?.data_result || [], page, state);
            products.push(part);
            if (state.page_size * page >= state.total) break;
        }
    }
    return parseRoom(shop, { ...entry, base, core, products });
}

async function collectReports({ shop, days, read, progress = () => {}, previous, saveRoom, signal }) {
    const entries = await inventory(shop, days, read, progress);
    const rows = [];
    let products = 0;
    for (const entry of entries) {
        signal?.throwIfAborted();
        const show = step => progress(entry.day.slice(5) + '  ' + step + '  ' + rows.length + '/' + entries.length + ' 场  ' + products + ' 条商品', {
            date: entry.day, phase: 'collecting', sessions: rows.length, total: entries.length, products
        });
        const room = entry.room;
        let row = await previous?.(room.live_room_id);
        if (!row || row.summary?.直播间 !== shop || row.summary.场次ID !== room.live_room_id ||
            row.summary.开播时间 !== room.live_start_ts * 1000 || row.summary.下播时间 !== room.live_end_ts * 1000 ||
            row.summary.活动场次 !== (entry.activity ? '是' : '否') || row.summary.商品数 !== row.products?.length) {
            row = await collectRoom(shop, entry, read, show);
            await saveRoom?.(row);
        }
        rows.push(row);
        products += row.products.length;
        show('核对完成');
    }
    return rows;
}

module.exports = { reader, collectReports };
