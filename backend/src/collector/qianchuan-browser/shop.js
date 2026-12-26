const { setTimeout: delay } = require('node:timers/promises');
const { origin, ReportError } = require('./network');
const { pointAt } = require('../automation-pointer');

const accounts = {
    'chikoku鞋类旗舰店': '74044191239',
    'chikoku女鞋旗舰店': '91073750640',
    'chikoku官方旗舰店': '32375266730'
};
const shops = Object.keys(accounts);

function shopName(shop, type) {
    return type === 'performance' && shop === 'chikoku女鞋旗舰店' ? shop + '-6' : shop;
}

function shopOrder(name, type) {
    const current = shops.find(shop => shop === name || shopName(shop, type) === name);
    return current ? [current, ...shops.filter(shop => shop !== current)] : [...shops];
}

function loginChoice(names, type, expectedShop) {
    const candidates = expectedShop ? [shopName(expectedShop, type), expectedShop, shopName(expectedShop, 'performance')]
        : shops.map(shop => shopName(shop, type));
    const name = candidates.find(target => names.includes(target));
    if (name && names.filter(value => value === name).length === 1) return name;
}

function isLogin(href) {
    const url = new URL(href);
    return url.origin === origin && /^\/login\/?$/.test(url.pathname);
}

async function readIdentity(page, requireVisibleId = false, onVerification, allowCompact = false) {
    const url = new URL(page.url());
    if (url.origin !== origin) return null;
    const ids = url.searchParams.getAll('aavid');
    if (ids.length > 1) return null;
    const info = await page.evaluate(compact => {
        const visible = node => node.getClientRects().length && node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
        if ([...document.querySelectorAll('#captcha_container, iframe[src*="captcha"]')].some(visible)) return { verification: true };
        const names = [...document.querySelectorAll('.qc-navigator-account .shop-name:not(.gray)')].filter(visible);
        let title, label;
        if (!names.length && compact) {
            const avatars = [...document.querySelectorAll('.qc-navigator-account [data-auto-id="popover-hover-slot"] .account-info-container')].filter(visible);
            if (avatars.length !== 1) return null;
            const titles = avatars[0].querySelectorAll('.shop-name:not(.gray)');
            const labels = avatars[0].querySelectorAll('.shop-name.gray');
            if (titles.length !== 1 || labels.length !== 1) return null;
            title = titles[0];
            label = labels[0];
        } else {
            if (names.length !== 1) return null;
            title = names[0];
            const header = title.closest('.account-info-box') || title.closest('.qc-navigator-account');
            label = [...header.querySelectorAll('.shop-name.gray')].find(visible);
        }
        const account = (label?.title || label?.textContent || '').trim().replace(/^ID\s*[：:]\s*/i, '');
        if (!names.length && !account) return null;
        return { name: title.textContent.trim(), account };
    }, allowCompact && ids.length === 1).catch(() => null);
    if (info?.verification) return onVerification ? onVerification() : null;
    if (!info?.name || (requireVisibleId && !info.account) || (ids.length && info.account && ids[0] !== info.account) || page.url() !== url.href) return null;
    const account = info.account || ids[0];
    if (!/^\d+$/.test(account)) return null;
    return { name: info.name, account };
}

async function waitForAccount(page, { signal, progress, type, inspect, expectedShop }, name, previousId, manual = false) {
    let start = Date.now();
    let timeout = name && !manual ? 30000 : 180000;
    let prompted = false;
    while (Date.now() - start < timeout) {
        signal.throwIfAborted();
        if (page.isClosed()) throw new ReportError('千川页面已关闭，请重新连接');
        const info = await inspect(page, paused => {
            start += paused;
            prompted = false;
        });
        const login = isLogin(page.url());
        if (!login && info && (!name || name === info.name) && info.account !== previousId) {
            if (expectedShop && info.name !== expectedShop && info.name !== shopName(expectedShop, 'performance')) {
                throw new ReportError('千川账户与目标店铺不符，请在内置浏览器登录 ' + expectedShop);
            }
            if (expectedShop && prompted) progress('已核对千川账户', false);
            return info;
        }
        if (!name && login) {
            const labels = page.locator('.account-list-item .nickname:visible');
            const target = loginChoice((await labels.allTextContents()).map(text => text.trim()), type, expectedShop);
            if (target) {
                progress('正在进入 ' + target);
                const label = labels.and(page.getByText(target, { exact: true }));
                await pointAt(page, label, 8000);
                await inspect(page);
                if (!isLogin(page.url())) continue;
                await label.click({ timeout: 8000 });
                name = target;
                start = Date.now();
                timeout = 30000;
            }
        }
        if (expectedShop && !prompted && ((login && (!name || manual)) || Date.now() - start > 4000)) {
            progress('请在内置浏览器登录千川并选择 ' + (name || expectedShop), true, page);
            prompted = true;
            timeout = 180000;
        } else if (manual && login && !prompted) {
            progress('请在 Chrome 中重新登录并选择原店铺');
            prompted = true;
        } else if (!prompted && Date.now() - start > 4000) {
            progress('请在 Chrome 中完成千川登录或验证，完成后自动继续');
            prompted = true;
        }
        await delay(400, null, { signal });
    }
    throw new ReportError(name ? '未能确认切换到目标店铺' : '未能确认千川账户，请完成登录或验证后继续');
}

async function switchShop(page, name, checks, previousId) {
    checks.signal.throwIfAborted();
    async function point(control) {
        await pointAt(page, control);
        await checks.inspect(page);
        checks.signal.throwIfAborted();
    }
    try {
        const menu = page.locator('.qc-navigator-account [data-auto-id="popover-hover-slot"]:visible');
        const change = page.locator('.checkout-account:visible').filter({ hasText: /^\s*切换\s*$/ });
        const target = page.locator('.qc-ui-navigator-account-item .account-name:visible').and(page.getByText(name, { exact: true }));
        await point(menu);
        await menu.hover({ timeout: 10000 });
        await point(change);
        await change.click({ timeout: 10000 });
        await point(target);
        await target.click({ timeout: 10000 });
    } catch {
        checks.signal.throwIfAborted();
        throw new ReportError('未找到千川账户切换入口或目标店铺，请检查登录和店铺权限');
    }
    return waitForAccount(page, checks, name, previousId);
}

function createVerificationCheck(signal, progress, read, source = '千川', expectedShop) {
    const waiting = new Map();
    const resume = source === '抖店' ? '正在重新核对抖店入口' : '正在重新核对千川账户';

    async function waitForClear(target) {
        if (expectedShop) progress('请在内置浏览器完成' + source + '验证', true, target);
        else if (!waiting.size) progress('遇到滑块验证码，请在 Chrome 完成' + source + '验证', true);
        let cleared = false;
        try {
            for (;;) {
                await delay(300, null, { signal });
                if (target.isClosed()) throw new ReportError(source + '页面已关闭，请重新连接');
                const info = await read(target);
                if (info === true) continue;
                cleared = true;
                return info;
            }
        } finally {
            waiting.delete(target);
            if (!waiting.size && !signal.aborted) {
                progress(cleared ? resume : source + '验证已中断', false);
            }
        }
    }

    return async function inspect(target, onPause) {
        signal.throwIfAborted();
        if (!waiting.has(target)) {
            const info = await read(target);
            if (info !== true && !waiting.has(target)) return info;
        }
        const start = Date.now();
        if (!waiting.has(target)) waiting.set(target, waitForClear(target));
        const info = await waiting.get(target);
        signal.throwIfAborted();
        onPause?.(Date.now() - start);
        return info;
    };
}

async function openShops(page, type, signal, progress, expectedShop) {
    const inspect = createVerificationCheck(signal, progress, target => readIdentity(target, type === 'performance', () => true, Boolean(expectedShop)),
        '千川', expectedShop);
    const checks = { signal, type, progress, inspect, expectedShop };
    const initial = await waitForAccount(page, checks);
    let active = initial;
    async function verify(target = page) {
        signal.throwIfAborted();
        if (isLogin(target.url())) {
            const resumed = await waitForAccount(target, checks, active.name, undefined, true);
            if (resumed.account !== active.account) throw new ReportError('重新登录后千川账户已变化');
        }
        let info = await inspect(target);
        // The header disappears while the single-page app replaces a route.
        for (let i = 0; !info && !target.isClosed() && i < 10; i++) {
            await delay(100, null, { signal });
            info = await inspect(target);
        }
        if (info?.name !== active.name || info.account !== active.account) {
            throw new ReportError('千川账户已切换或无法确认，请核对后继续');
        }
    }
    return {
        async reattach(replacement) {
            await waitForAccount(replacement, checks, active.name);
            await verify(replacement);
            page = replacement;
        },
        order: shopOrder(initial.name, type),
        get needsRestore() { return active.name !== initial.name; },
        plansFirst: new URL(page.url()).pathname.startsWith('/overall-prom'),
        async select(shop) {
            if (expectedShop && shop !== expectedShop) throw new ReportError('千川店铺与内置浏览器登录会话不符');
            const name = shopName(shop, type);
            await verify();
            if (active.name !== name) active = await switchShop(page, name, checks, active.account);
            await verify();
            return { account: active.account, keyword: accounts[shop], verify };
        },
        async restore() {
            if (active.name === initial.name || signal.aborted || page.isClosed()) return;
            await verify();
            progress('正在恢复原店铺');
            const result = await switchShop(page, initial.name, checks, active.account);
            if (result.account !== initial.account) throw new ReportError('请检查千川当前店铺');
        }
    };
}

module.exports = { shops, openShops, readIdentity, shopName, shopOrder, loginChoice, isLogin, createVerificationCheck };
