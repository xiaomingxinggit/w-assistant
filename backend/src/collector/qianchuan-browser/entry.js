const { origin, ReportError } = require('./network');
const { createVerificationCheck } = require('./shop');
const { watchNoticeOverlays } = require('../notice-overlays');
const { installPointer, pointAt } = require('../automation-pointer');

const home = new URL('https://fxg.jinritemai.com/ffa/mshop/homepage/index');

// Chrome can detach its debugger when this hidden iframe launches the native app bridge.
function guardDispatch(marker) {
    if (window !== top || location.origin !== 'https://qianchuan.jinritemai.com') return;
    if (marker && !window.__wAssistantDocument) {
        Object.defineProperty(window, '__wAssistantDocument', { value: marker });
    }
    const proto = HTMLIFrameElement.prototype;
    const installed = Symbol.for('w-assistant.qianchuan.dispatch');
    if (proto[installed]) return;
    const address = 'bytedance://dispatch_message/';
    const src = Object.getOwnPropertyDescriptor(proto, 'src');
    const setAttribute = proto.setAttribute;
    Object.defineProperty(proto, 'src', {
        ...src,
        set(value) {
            if (value !== address) src.set.call(this, value);
        }
    });
    Object.defineProperty(proto, 'setAttribute', {
        configurable: true, writable: true,
        value(name, value) {
            if (value === address && typeof name === 'string' && name.toLowerCase() === 'src') return;
            return setAttribute.apply(this, arguments);
        }
    });
    Object.defineProperty(proto, installed, { value: true });
}

async function registerReportScripts(page, marker) {
    await page.addInitScript(guardDispatch, marker);
    await page.addInitScript(watchNoticeOverlays);
    await page.addInitScript(installPointer);
}

async function prepareReportPage(page, marker) {
    await registerReportScripts(page, marker);
    // The popup's initial document can have committed before Playwright delivers the event.
    try {
        await page.evaluate(guardDispatch, marker);
        await page.evaluate(watchNoticeOverlays);
        await page.evaluate(installPointer);
    } catch (error) {
        if (!error.message.includes('Execution context was destroyed')) throw error;
    }
}

async function enterFromDoudian(page, signal, progress, expectedShop) {
    signal.throwIfAborted();
    progress('正在打开抖店');
    await page.addInitScript(watchNoticeOverlays);
    await page.addInitScript(installPointer);
    await page.goto(home.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const text = page.getByText('巨量千川', { exact: true }).filter({ visible: true });
    const links = expectedShop ? text.or(page.locator('[aria-label="巨量千川"], [title="巨量千川"]')
        .filter({ visible: true, hasNot: text })) : text;
    const captcha = page.locator('#captcha_container:visible, iframe[src*="captcha"]:visible').first();
    const inspect = createVerificationCheck(signal, progress, () => captcha.isVisible(), '抖店', expectedShop);
    if (!expectedShop && new URL(page.url()).origin !== home.origin) progress('请在 Chrome 中登录抖店');
    const start = Date.now();
    let deadline = start + (expectedShop ? 180000 : 90000);
    let prompted = false;
    do {
        const current = new URL(page.url());
        if (expectedShop && !prompted && (current.origin !== home.origin ||
            /login|signin|passport/i.test(current.pathname) || Date.now() - start > 4000)) {
            prompted = true;
            progress('请在内置浏览器登录抖店 ' + expectedShop, true, page);
        }
        const timeout = deadline - Date.now();
        if (timeout <= 0) throw new ReportError('未找到巨量千川入口，请确认抖店登录状态和店铺权限');
        try {
            await links.or(captcha).first().waitFor({ state: 'visible', timeout: expectedShop ? Math.min(timeout, 1000) : timeout });
        } catch {
            signal.throwIfAborted();
            if (expectedShop && !page.isClosed() && timeout > 1000) continue;
            throw new ReportError('未找到巨量千川入口，请确认抖店登录状态和店铺权限');
        }
        await inspect(page, paused => { deadline += paused; });
    } while (!await links.count());
    if (prompted) progress('正在核对抖店入口', false);
    signal.throwIfAborted();
    let entry;
    const total = await links.count();
    for (let i = 0; i < total; i++) {
        const link = links.nth(i);
        const box = await link.boundingBox();
        if (!box || box.y < 0 || box.y >= 100) continue;
        if (entry) throw new ReportError('抖店顶部存在多个巨量千川入口');
        entry = link;
    }
    if (!entry || new URL(page.url()).origin !== home.origin) throw new ReportError('无法确认抖店顶部的巨量千川入口');
    progress('正在从抖店进入千川');
    await pointAt(page, entry, 6000);
    await inspect(page);
    if (new URL(page.url()).origin !== home.origin) throw new ReportError('抖店页面已切换');
    await entry.hover({ timeout: 6000 });
    signal.throwIfAborted();
    if (new URL(page.url()).origin !== home.origin) throw new ReportError('抖店页面已切换');
    try {
        const [popup] = await Promise.all([
            page.waitForEvent('popup', { timeout: 15000 }),
            entry.click({ timeout: 8000 })
        ]);
        let timer, waiting = false;
        if (expectedShop) {
            timer = setTimeout(() => {
                if (signal.aborted || popup.isClosed() || new URL(popup.url()).origin === origin) return;
                waiting = true;
                progress('请在内置浏览器完成千川登录或授权', true, popup);
            }, 1500);
        }
        try {
            await popup.waitForURL(url => url.origin === origin, { waitUntil: 'commit', timeout: expectedShop ? 180000 : 15000 });
        } finally { clearTimeout(timer); }
        if (waiting) progress('正在核对千川账户', false);
        signal.throwIfAborted();
        if (new URL(popup.url()).origin !== origin) throw new Error();
        return popup;
    } catch {
        signal.throwIfAborted();
        throw new ReportError('未能从抖店打开千川，请检查弹窗权限和登录状态');
    }
}

module.exports = { guardDispatch, registerReportScripts, prepareReportPage, enterFromDoudian };
