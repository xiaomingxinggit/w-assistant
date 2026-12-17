const { setTimeout: delay } = require('node:timers/promises');

const origin = 'https://compass.jinritemai.com';
const overview = origin + '/shop/live-overview';
const metrics = ['千次观看用户支付金额', '观看-成交率(人数)', '人均观看时长', '投放消耗(店铺绑定)',
    '成交老粉占比', '观看-互动率(人数)', '观看-关注率(人数)', '退款金额占比'];
const products = ['累计用户支付金额', '商品曝光人数', '商品点击人数', '曝光-点击转化率', '点击-成交转化率', '商品千次曝光成交'];

function screenRoom(href) {
    const url = new URL(href);
    if (url.origin !== origin || url.username || url.password || url.pathname !== '/screen/live/shop') return '';
    const ids = url.searchParams.getAll('live_room_id');
    return ids.length === 1 && /^[1-9]\d{0,29}$/.test(ids[0]) ? ids[0] : '';
}

function check(page, signal) {
    signal?.throwIfAborted();
    if (page.isClosed()) throw new Error('罗盘页面已关闭');
}

async function until(page, signal, timeout, error, read, interval = 120) {
    const deadline = Date.now() + timeout;
    do {
        check(page, signal);
        const result = await read();
        if (result) return result;
        await delay(interval, null, { signal });
    } while (Date.now() < deadline);
    throw new Error(error);
}

// 在同一个页面快照中复核店名和目标，避免切店或重绘后点到另一行。
function inspectOverview({ action, shop, target }) {
    const visible = node => node && !node.closest('[hidden], [aria-hidden="true"]') && node.getClientRects().length &&
        node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const text = node => node?.innerText?.trim().replace(/\s+/g, ' ') || '';
    const all = (node, selector) => [...node.querySelectorAll(selector)].filter(visible);
    if (location.origin !== 'https://compass.jinritemai.com' || !/^\/shop\/live-overview\/?$/.test(location.pathname)) return {};
    if (all(document, '#captcha_container, iframe[src*="captcha"]').length) return { login: true };
    const header = document.querySelector('#compass-shop-header [class*="userName-"]') ||
        document.querySelector('#compass-shop-header .ecom-dropdown-trigger');
    if (!visible(header) || !text(header)) {
        return { login: /扫码登录|登录抖店|请先登录|安全验证/.test(document.body?.innerText || '') };
    }
    if (action === 'read') return { shop: text(header) };
    if (text(header) !== shop) return { error: '当前店铺已变更，请重新启动' };
    if (action === 'menu') {
        const menu = all(document, '[class*="dropDownWrapper-"] [class*="switchAccount-"]')
            .find(node => text(node) === '切换数据视角');
        if (menu) {
            menu.click();
            return { done: true };
        }
        return {};
    }
    if (action === 'choose') {
        const dialog = all(document, '[role="dialog"]').find(node => text(node).includes('请选择店铺'));
        if (!dialog) return {};
        const rows = all(dialog, '[class*="index_roleItem__"]');
        if (!rows.length) return {};
        const matches = rows.filter(node => text(node.querySelector('[class*="index_introName__"]')) === target);
        if (matches.length > 1) return { error: '指定店铺重名，请在罗盘手动切换' };
        const choice = matches[0];
        if (!choice || !text(choice).includes('正常营业') || choice.matches('[disabled], [aria-disabled="true"]')) {
            return { error: '指定店铺不可用，请检查授权和营业状态' };
        }
        choice.click();
        return { done: true };
    }
    const section = all(document, '[class*="livingContainer-"]')[0];
    if (!section) {
        const last = all(document, '[class*="lastRoomContainer-"]')[0];
        return { waiting: /近一场直播|未开播|暂无直播/.test(text(last)) };
    }
    if (!text(section).includes('正在直播')) return {};
    const buttons = all(section, 'button, a[href]').filter(node => {
        if (node.disabled || text(node) !== '大屏') return false;
        const card = node.closest('[class*="card-"]');
        return card && text(card).includes('直播中') && text(card.querySelector('[class*="nickname-"]')) === shop;
    });
    if (buttons.length > 1) return { error: '发现多个本店直播间，请指定房间号' };
    const button = buttons[0];
    if (!button) return all(section, '[class*="nickname-"]').length ? { error: '未匹配本店直播账号，请指定房间号' } : {};
    if (button.href) return { href: button.href };
    const id = button.dataset.liveRoomId || button.dataset.roomId;
    if (id) return { id };
    if (action === 'click') button.click();
    return { popup: true };
}

async function inspect(page, action, shop, target) {
    const result = await page.evaluate(inspectOverview, { action, shop, target }).catch(error => {
        if (/Execution context was destroyed|Cannot find context with specified id/.test(error.message)) return {};
        throw error;
    });
    if (result.error && action !== 'room') throw new Error(result.error);
    return result;
}

async function selectShop(page, shop, { signal, onState = () => {} } = {}) {
    let login = false;
    let switched = false;
    let redirected = false;
    let since = Date.now();
    for (;;) {
        check(page, signal);
        const url = new URL(page.url());
        if (url.origin === origin && /^\/shop\/?$/.test(url.pathname) && !redirected) {
            redirected = true;
            await page.goto(overview, { waitUntil: 'domcontentloaded', timeout: 30000 });
            continue;
        }
        const onOverview = url.origin === origin && /^\/shop\/live-overview\/?$/.test(url.pathname);
        const current = onOverview ? await inspect(page, 'read') : {};
        if (!onOverview || current.login) {
            if (!login) onState('login', '请在 Chrome 中完成登录或验证');
            login = true;
            since = Date.now();
        } else if (current.shop) {
            login = false;
            if (!shop || current.shop === shop) return current.shop;
            if (!switched) {
                onState('finding', '正在切换店铺');
                check(page, signal);
                const header = page.locator('#compass-shop-header [class*="userName-"]:visible, #compass-shop-header .ecom-dropdown-trigger:visible').first();
                await header.hover({ timeout: 5000 });
                let clickAt = Date.now() + 1500;
                await until(page, signal, 10000, '未找到切换数据视角，请检查店铺权限', async () => {
                    if ((await inspect(page, 'menu', current.shop)).done) return true;
                    if (Date.now() >= clickAt) {
                        clickAt = Infinity;
                        await header.click({ timeout: 2500 });
                    }
                });
                await until(page, signal, 10000, '指定店铺不可用，请检查店铺授权', async () =>
                    (await inspect(page, 'choose', current.shop, shop)).done);
                since = Date.now();
                switched = true;
                redirected = false;
            }
        }
        if (Date.now() - since > 30000) throw new Error(switched ? '切换店铺失败，请检查罗盘店铺' : '未找到当前店铺，请检查登录');
        await delay(login ? 700 : 240, null, { signal });
    }
}

async function resolvePopup(page, shop, signal) {
    // 罗盘可能使用 noopener，此时通过来源参数识别本次从概览打开的临时标签。
    const context = page.context();
    const initial = new Set(context.pages());
    let screen;
    try {
        check(page, signal);
        if (!(await inspect(page, 'click', shop)).popup) throw new Error('在播入口已变化，请重试');
        return await until(page, signal, 25000, '无法确认本店大屏，请指定房间号', async () => {
            if (!screen) {
                for (const candidate of context.pages()) {
                    if ((candidate !== page && initial.has(candidate)) || !screenRoom(candidate.url())) continue;
                    const params = new URL(candidate.url()).searchParams;
                    const fromOverview = params.get('source') === 'compass-live-overview'
                        && params.get('from_page') === '/shop/live-overview';
                    if (candidate === page || fromOverview || await candidate.opener() === page) {
                        screen = candidate;
                        break;
                    }
                }
            }
            if (!screen) return;
            if (screen.isClosed()) throw new Error('大屏标签已关闭');
            const name = await screen.locator('[class*="accountName--"]:visible').first()
                .innerText({ timeout: 300 }).catch(() => '');
            if (!name) return;
            if (name.trim().replace(/\s+/g, ' ') !== shop) throw new Error('大屏店铺与指定店铺不一致');
            if (screen !== page && (await inspect(page, 'read')).shop !== shop) throw new Error('当前店铺已变更，请重新启动');
            return screenRoom(screen.url());
        });
    } finally {
        if (screen && screen !== page && !screen.isClosed()) await screen.close().catch(() => {});
    }
}

async function discoverRoom(page, target, { signal, onState = () => {}, roomId } = {}) {
    check(page, signal);
    if (roomId) return { roomId, shop: target };
    let shop = target;
    for (;;) {
        shop = await selectShop(page, shop, { signal, onState });
        onState('finding', '正在查找本店直播间');
        let previous;
        const room = await until(page, signal, 40000, '未找到直播概览，请检查登录和店铺', async () => {
            const current = await inspect(page, 'room', shop);
            if (current.login || !page.url().startsWith(overview)) return { retry: true };
            const identity = JSON.stringify(current);
            if (identity === previous && (current.error || current.href || current.id || current.popup || current.waiting)) return current;
            previous = identity;
        }, 350);
        if (room.retry) continue;
        if (room.error) throw new Error(room.error);
        if (room.waiting) {
            onState('waiting', '本店未开播，等待开播');
            await delay(30000, null, { signal });
            check(page, signal);
            await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
            continue;
        }
        const id = room.href ? screenRoom(room.href) : room.id || await resolvePopup(page, shop, signal);
        if (!/^[1-9]\d{0,29}$/.test(id)) throw new Error('无法识别本店大屏，请指定房间号');
        return { roomId: id, shop };
    }
}

// 罗盘的复选框每次选择后都可能重绘。每轮从当前弹窗读取最新状态，只操作一项。
function configureStep({ href, role, labels, activated, opened, previous, changed, submitted, order, cancel }) {
    if (location.href !== href) return { error: '大屏已切换，请重新启动' };
    const visible = node => node.getClientRects().length && node.checkVisibility({ checkVisibilityCSS: true });
    const byText = (container, selector, label) => [...container.querySelectorAll(selector)]
        .find(el => visible(el) && el.textContent.trim() === label);
    const dialog = [...document.querySelectorAll('[class*="checkboxModalWrap"]')].find(visible);
    if (cancel) {
        if (dialog) byText(dialog, 'button', '取消')?.click();
        return;
    }
    const goods = role === 'products';
    const hasColumns = goods && !dialog && location.hash === '#product'
        && labels.every(label => byText(document, 'th, [role="columnheader"]', label));
    if (submitted || hasColumns) {
        if (dialog) return {};
        if (!goods) return { done: true };
        const header = byText(document, 'th, [role="columnheader"]', '累计用户支付金额');
        if (!header) return {};
        const direction = header.getAttribute('aria-sort');
        if (direction === 'descending') return { done: true };
        if (direction === order) return {};
        header.click();
        return { order: direction };
    }
    if (!dialog) {
        if (opened) return {};
        if (goods && !activated && location.hash !== '#product') {
            const tab = [...document.querySelectorAll('a[href$="#product"], [role="tab"]')].find(node =>
                visible(node) && (node.getAttribute('href')?.endsWith('#product') || node.textContent.includes('商品')));
            if (tab && tab.getAttribute('aria-selected') !== 'true') {
                tab.click();
                return { activated: true };
            }
        }
        const button = goods ? byText(document, 'button', '配置列表') :
            document.querySelector('[class*="topBtn--"] > [class*="config--"]');
        if (!button || !visible(button) || button.disabled) return {};
        button.click();
        return { opened: true };
    }
    const options = [...dialog.querySelectorAll('input[type="checkbox"]')].map(input =>
        ({ input, name: input.closest('label')?.textContent.trim() }));
    const selected = options.filter(item => item.input.checked);
    if (!goods && (selected.length < 6 || selected.length > 12)) return {};
    if (labels.some(name => !options.some(item => item.name === name))) return {};
    if (previous && !options.some(item => item.name === previous.name && item.input.checked === previous.checked)) return {};
    const missing = options.find(item => labels.includes(item.name) && !item.input.checked);
    const extra = selected.find(item => item.name && !labels.includes(item.name) && !item.input.disabled);
    if (missing || extra) {
        const limit = goods ? 6 : 12;
        const next = missing && !missing.input.disabled && selected.length < limit ? missing : extra;
        if (!next || (next === extra && !goods && selected.length === 6)) return {};
        const checked = !next.input.checked;
        next.input.click();
        return { previous: { name: next.name, checked }, changed: true };
    }
    if (selected.length !== labels.length || !labels.every(name => selected.some(item => item.name === name))) {
        return { error: '罗盘指标选项不唯一，请检查配置' };
    }
    const button = byText(dialog, 'button', changed || !opened ? '确认' : '取消');
    if (!button || button.disabled) return {};
    button.click();
    return { submitted: true };
}

async function configurePage(page, role, { signal, ready }) {
    check(page, signal);
    if (ready()) return;
    const room = screenRoom(page.url());
    if (!room) throw new Error('未能打开大屏，请检查登录状态');
    const state = { role, labels: role === 'products' ? products : metrics };
    const label = role === 'products' ? '商品六项指标及支付金额倒序' : '直播八项指标';
    let sorts = 0;
    try {
        await until(page, signal, 30000, label + '配置超时，请检查罗盘页面', async () => {
            const href = page.url();
            if (screenRoom(href) !== room) throw new Error('直播间已切换，请重新启动');
            if (ready()) return true;
            const step = await page.evaluate(configureStep, { ...state, href });
            if (step.error) throw new Error(step.error);
            if ('order' in step && ++sorts > 3) throw new Error('累计用户支付金额未设置为倒序');
            Object.assign(state, step);
            return step.done;
        });
        await until(page, signal, 30000, '等待' + label + '回传超时，请重试', ready);
    } finally {
        if (state.opened && !state.submitted && !page.isClosed() && screenRoom(page.url()) === room) {
            await page.evaluate(configureStep, { href: page.url(), cancel: true }).catch(() => {});
        }
    }
}

module.exports = { selectShop, discoverRoom, configurePage };
