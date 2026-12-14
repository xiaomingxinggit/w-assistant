const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { pointAt } = require('../src/collector/automation-pointer');
const { enterFromDoudian, prepareReportPage } = require('../src/collector/qianchuan-browser/entry');
const { openShops, shops } = require('../src/collector/qianchuan-browser/shop');

const home = 'https://qianchuan.jinritemai.com/home?aavid=123';
const frame = '[data-compass-glow]';
const arrow = '[data-compass-pointer]';

async function fixture(t) {
    const browser = await chromium.launch({
        channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking']
    });
    t.after(() => browser.close());
    const context = await browser.newContext({ reducedMotion: 'no-preference', serviceWorkers: 'block' });
    context.setDefaultTimeout(4000);
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    t.after(() => assert.deepEqual(errors, []));
    await context.route('**/*', route => route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><style>
            body { margin: 24px }
            button, a { display: block; margin-bottom: 30px; width: 160px; text-align:center }
        </style>
        <a target="_blank" href="${home}">巨量千川</a>
        <div class="qc-navigator-account">
            <button data-auto-id="popover-hover-slot" class="shop-name">${shops[0]}</button>
            <button class="checkout-account">切换</button>
        </div>
        <div class="qc-ui-navigator-account-item" style="margin-top:100vh">
            <button class="account-name" onclick="document.querySelector('.shop-name').textContent=this.textContent;
                history.replaceState(null,'','?aavid=456')">${shops[1]}</button>
        </div>
        <iframe srcdoc="<p>内嵌页面</p>"></iframe>
        <script>
            window.hits = []
            for (const name of ['pointerover', 'pointerdown']) document.addEventListener(name, event => {
                if (!event.isTrusted || !event.target.matches('a,button')) return
                const host = document.querySelector('${arrow}')
                const rect = host?.getBoundingClientRect()
                const distance = rect && Math.hypot(rect.x + 3 - event.clientX, rect.y + 3 - event.clientY)
                hits.push([name, event.target.textContent, distance < 3,
                    Boolean(host?.shadowRoot.querySelector('svg').getAnimations().length)])
            })
        </script>`
    }));
    return context.newPage();
}

test('抖店入口先移动指针再点击，千川弹窗和整页重载中只有一层蓝光', async t => {
    const page = await fixture(t);
    const existing = await page.context().newPage();
    await existing.goto(home);
    const popup = await enterFromDoudian(page, AbortSignal.timeout(12000), () => {});
    assert.deepEqual(await page.evaluate(() => window.hits), [
        ['pointerover', '巨量千川', true, false], ['pointerdown', '巨量千川', true, true]
    ]);
    await prepareReportPage(popup);
    assert.equal(await popup.locator(frame + ' ' + arrow).count(), 1);
    await popup.reload();
    assert.deepEqual(await popup.locator(frame).boundingBox(), { x: 0, y: 0, ...popup.viewportSize() });
    assert.equal(await popup.locator(arrow).count(), 1);
    assert.equal(await popup.frames()[1].locator(frame).count(), 0);
    assert.equal(await existing.locator(frame).count(), 0);
    await popup.goto('https://qianchuan.jinritemai.com.example.org/');
    assert.equal(await popup.locator(frame).count(), 0);
});

test('指针从中央出发，独立于蓝光呼吸，减少动态效果时仍对准切店控件', async t => {
    const page = await fixture(t);
    await page.goto(home);
    await prepareReportPage(page);
    assert.equal(await page.locator(frame).count(), 1);
    const { width, height } = page.viewportSize();
    assert.deepEqual(await page.locator(arrow).boundingBox(), { x: width / 2 - 3, y: height / 2 - 3, width: 21, height: 21 });
    const glow = page.locator(frame);
    assert.ok(await glow.evaluate(node => {
        const animations = node.getAnimations({ subtree: true });
        const effect = animations[0]?.effect;
        const timing = effect?.getTiming();
        return animations.length === 1 && timing.iterations === Infinity && timing.direction === 'alternate' &&
            timing.duration === 2200 && !effect.target.contains(node.querySelector('[data-compass-pointer]')) &&
            effect.getKeyframes()[0].opacity !== effect.getKeyframes()[1].opacity;
    }));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(selector => !document.querySelector(selector).getAnimations({ subtree: true }).length, frame);
    assert.match(await glow.evaluate(node => getComputedStyle(node).boxShadow), /inset/);
    const browser = await openShops(page, 'products', AbortSignal.timeout(6000), () => {});
    assert.equal((await browser.select(shops[1])).account, '456');
    assert.deepEqual(await page.evaluate(name => window.hits.filter(hit => hit[0] === 'pointerdown' || hit[1] === name), shops[0]), [
        ['pointerover', shops[0], true, false],
        ['pointerdown', '切换', true, false],
        ['pointerdown', shops[1], true, false]
    ]);
});

test('页面暂停或取消动效时指针仍会到达目标，不阻塞采集', { timeout: 7000 }, async t => {
    const page = await fixture(t);
    await page.goto(home);
    await prepareReportPage(page);
    for (const [action, selector] of [['cancel', '.shop-name'], ['pause', '.checkout-account']]) {
        const target = page.locator(selector);
        const interrupt = page.waitForFunction(({ arrow, action }) => {
            const animation = document.querySelector(arrow).getAnimations()[0];
            if (!animation) return false;
            animation[action]();
            return true;
        }, { arrow, action });
        await Promise.all([pointAt(page, target), interrupt]);
        const rect = await target.boundingBox();
        const tip = await page.locator(arrow).boundingBox();
        assert.ok(Math.hypot(tip.x + 3 - rect.x - rect.width / 2, tip.y + 3 - rect.y - rect.height / 2) < 1);
    }
});
