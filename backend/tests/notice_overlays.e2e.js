const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { enterFromDoudian, prepareReportPage } = require('../src/collector/qianchuan-browser/entry');

const dian = 'https://fxg.jinritemai.com/ffa/mshop/homepage/index';
const qc = 'https://qianchuan.jinritemai.com/home';
const compass = 'https://compass.jinritemai.com/shop';
const shell = `<!doctype html><meta charset="utf-8">
    <style>.cover { position:fixed; inset:0; background:rgba(0,0,0,.45); z-index:1200 }
    [role=dialog] { background:white; padding:16px; margin:80px auto; width:480px }</style>
    <main><a href="${qc}" target="_blank">巨量千川</a><button id="target">报表</button></main>
    <script>window.actions = []; document.addEventListener('click', e => actions.push(e.target.innerText), true)</script>`;
const doudianNotice = `<div class="cover" id="dian-layer">
    <section class="ws-arrival-modal" role="dialog" aria-modal="true">
        <div class="ws-arrival-modal-content"><button aria-label="关闭弹窗">×</button>
            <h3>商品信息不一致请在7天内修改</h3>
            <button>查看详情</button><button>知道了</button>
        </div>
    </section></div>`;
const qcNotice = `<div class="portal">
    <div class="aurora-qc-modal-mask cover"></div><div class="aurora-qc-modal-wrapper cover">
        <div class="aurora-qc-modal" role="dialog" aria-modal="true">
            <div class="aurora-qc-modal-container">
                <button aria-label="关闭">×</button><h3>低效计划清理通知</h3><button>去删除</button>
            </div>
        </div>
    </div></div>`;

async function fixture(t) {
    const browser = await chromium.launch({
        channel: 'chrome', headless: true,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking']
    });
    t.after(() => browser.close());
    const context = await browser.newContext({ serviceWorkers: 'block' });
    context.setDefaultTimeout(2200);
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    await context.route('**/*', route => {
        const url = route.request().url();
        const notice = url === dian ? doudianNotice : url === qc ? qcNotice : '';
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: shell + notice });
    });
    return { page: await context.newPage(), context, errors };
}

test('抖店与千川通知直接移除遮罩和弹窗，原入口可点击，通知按钮未触发', async t => {
    const { page, context, errors } = await fixture(t);
    const existing = await context.newPage();
    await existing.goto(qc);
    const popup = await enterFromDoudian(page, AbortSignal.timeout(12000), () => {});
    await prepareReportPage(popup);
    await popup.locator('#target').click();
    assert.equal(await page.locator('#dian-layer').count(), 0);
    assert.equal(await popup.locator('.cover, [role=dialog]').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.actions), ['巨量千川']);
    assert.deepEqual(await popup.evaluate(() => window.actions), ['报表']);
    assert.equal(await existing.locator('[role=dialog]').count(), 1);
    assert.deepEqual(errors, []);
});

test('已加载的千川页面、后续导航、异步填充和重复挂载的通知都能被清除', async t => {
    const { page, errors } = await fixture(t);
    await page.goto(qc);
    await prepareReportPage(page);
    await page.locator('.cover').first().waitFor({ state: 'detached' });
    await page.goto(qc + '/report');
    for (let i = 0; i < 2; i++) {
        await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), qcNotice.replace('低效计划清理通知', ''));
        await page.locator('h3').evaluate(el => { el.textContent = '低效计划清理通知'; });
        await page.locator('#target').click();
        assert.equal(await page.locator('.cover, [role=dialog]').count(), 0);
    }
    assert.deepEqual(await page.evaluate(() => window.actions), ['报表', '报表']);
    assert.deepEqual(errors, []);
});

test('处理普通通知时保留验证、表单、确认、业务浮层及无关站点', async t => {
    const { page, errors } = await fixture(t);
    await page.goto(qc + '/report');
    await prepareReportPage(page);
    const protectedDialogs = [
        qcNotice.replace('去删除', '<input type="text">'),
        qcNotice.replace('低效计划清理通知', '确认删除计划吗？'),
        qcNotice.replace('<h3>低效计划清理通知</h3>', '<h3>确认操作</h3><p>低效计划清理通知</p>'),
        qcNotice.replace('去删除', '确认删除'),
        qcNotice.replace('去删除', ''),
        qcNotice.replace('低效计划清理通知', '登录验证'),
        qcNotice.replace('去删除', '<div id="captcha_container">滑块</div>'),
        qcNotice.replace('去删除', '<iframe src="/captcha"></iframe>')
    ];
    const loading = '<div class="cover" id="loading" aria-busy="true"></div>';
    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html),
        protectedDialogs.join('') + loading + qcNotice);
    await page.waitForFunction(count => document.querySelectorAll('[role=dialog]').length === count, protectedDialogs.length);
    assert.equal(await page.locator('.aurora-qc-modal-mask').count(), protectedDialogs.length);
    assert.equal(await page.locator('#captcha_container, iframe, #loading').count(), 3);
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    await page.goto('https://qianchuan.jinritemai.com.example.org/');
    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), qcNotice);
    assert.equal(await page.locator('[role=dialog]').count(), 1);
    assert.deepEqual(errors, []);
});

test('通知与遮罩同在全屏容器内时，清除后不残留拦截点击的空层', async t => {
    const { page, errors } = await fixture(t);
    await page.goto(qc + '/report');
    await prepareReportPage(page);
    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html),
        qcNotice.replace('class="portal"', 'class="portal cover"'));
    await page.locator('#target').click();
    assert.equal(await page.locator('.cover').count(), 0);
    assert.deepEqual(errors, []);
});

test('罗盘普通公告遮罩可直接移除，未命中的操作弹窗和独立遮罩保留', async t => {
    const { page, errors } = await fixture(t);
    await page.goto(compass);
    await prepareReportPage(page);
    const announcement = qcNotice.replaceAll('aurora-qc-', 'aurora-')
        .replace('低效计划清理通知', '数据更新公告').replace('去删除', '我知道了');
    const confirmation = announcement.replace('数据更新公告', '确认切换店铺').replace('我知道了', '确认');
    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), confirmation + announcement);
    await page.getByText('数据更新公告').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.cover').count(), 2);
    assert.equal(await page.getByText('确认切换店铺').count(), 1);
    assert.deepEqual(errors, []);
});

test('无特定类名的遮罩依靠同组结构移除，旁边的验证和加载遮罩保持不变', async t => {
    const { page, errors } = await fixture(t);
    await page.goto(qc + '/report');
    await prepareReportPage(page);
    const localMask = qcNotice.replace('aurora-qc-modal-mask cover', 'cover');
    const external = '<div class="captcha-mask cover"></div><div class="loading-mask cover"></div>';
    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), localMask + external + doudianNotice);
    await page.getByText('低效计划清理通知').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.portal .cover').count(), 0);
    assert.equal(await page.locator('.captcha-mask, .loading-mask').count(), 2);
    assert.deepEqual(errors, []);
});
