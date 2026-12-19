const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');
const { SpeechModel } = require('../src/collector/transcription/model');
const { playerPage } = require('./transcription_fixture');

const samples = process.env.WA_ASR_SAMPLES;
const shots = process.env.WA_TRANSCRIPTION_SHOTS;
const shops = ['chikoku官方旗舰店', 'chikoku鞋类旗舰店', 'chikoku女鞋旗舰店'];
const slots = ['chrome', 'edge', 'firefox'];

async function setup(t, model) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-speech-'));
    const browser = await chromium.launch({ channel: 'chrome', headless: true,
        args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling'] });
    const contexts = new Map();
    const liveChrome = {
        async launchPersistentContext(profile) {
            const index = shops.indexOf(path.basename(profile));
            const context = await browser.newContext({ serviceWorkers: 'block' });
            contexts.set(index, context);
            await context.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.origin !== 'https://compass.jinritemai.com' || route.request().resourceType() !== 'document') {
                    return route.abort();
                }
                const wav = fs.readFileSync(path.join(samples, index + '.wav'), 'base64');
                return route.fulfill({ contentType: 'text/html; charset=utf-8', body: playerPage(200 + index * 80, wav) });
            });
            return context;
        },
        async discoverRoom(_, shop) { return { roomId: String(100 + shops.indexOf(shop)), shop }; },
        async configurePage() {}
    };
    const server = new CollectorServer({ port: 0, settingsDir: dir, dataDir: dir,
        browserCollection: { liveChrome, transcription: { model } } });
    const errors = [];
    t.after(async () => {
        await new Promise(resolve => server.stop(resolve));
        await browser.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
        assert.deepEqual(errors, []);
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    const local = 'http://127.0.0.1:' + port;
    const dash = await browser.newPage({ viewport: { width: 1440, height: 1000 }, timezoneId: 'America/New_York' });
    dash.on('pageerror', err => errors.push(err.message));
    await dash.route('**/*', route => new URL(route.request().url()).origin === local ? route.continue() : route.abort());
    await dash.goto(local);
    dash.setDefaultTimeout(12000);
    const panel = dash.locator('#livePreview');
    assert.equal(await panel.count(), 1);
    await panel.waitFor();
    return { dash, panel, server, contexts };
}

test('缺模型时允许查看历史，按需下载并能重试，未启动监控时禁用转录', { timeout: 25000 }, async t => {
    let state = 'missing';
    const model = {
        view: () => ({ state, sizeMiB: 227, progress: 0 }),
        async install() { state = state === 'missing' ? 'error' : 'ready'; },
        cancel() {}
    };
    const { dash, panel } = await setup(t, model);
    await panel.getByRole('button', { name: /下载模型/ }).click();
    await panel.getByRole('button', { name: /重新下载/ }).click();
    assert.ok(await panel.getByRole('button', { name: '全部转录' }).isDisabled());
    await panel.getByRole('button', { name: '转录记录' }).click();
    await dash.getByText('暂无转录记录').waitFor();
    await dash.keyboard.press('Escape');
    assert.equal(await dash.locator('dialog[open]').count(), 0);
});

test('弹幕与大号主播话术框独立，新增字逐步出现，修订不重复，翻阅时停跟随', async t => {
    const { dash, panel, server } = await setup(t, { view: () => ({ state: 'ready' }), cancel() {} });
    const card = panel.locator('.preview-card').first();
    const box = card.locator('.speech-text');
    assert.equal(await box.count(), 1);
    await dash.emulateMedia({ reducedMotion: 'no-preference' });
    const monitor = server.liveMonitor.view();
    monitor.sessions.chrome = { roomId: '101', state: 'loading' };
    server.liveMonitor.view = () => monitor;
    server.broadcastSnapshot();
    await dash.evaluate(() => window.addEventListener('live:transcription', event => {
        const session = event.detail.sessions.chrome;
        window.lastSpeech = session?.partial?.text ?? session?.lines.at(-1)?.text;
    }));
    const stream = async (text, final, count = 0) => {
        const line = { text, startMs: 1700100000000, endMs: 1700100002300 };
        const lines = Array.from({ length: count }, (_, i) => ({
            text: '第' + i + '条商品介绍', startMs: 1700000000000 + i * 6000, endMs: 1700000005000 + i * 6000
        }));
        if (final) lines.push(line);
        const chrome = { roomId: '101', id: 'test', shop: '测试店铺', state: 'listening',
            lines, active: true, partial: final ? null : line };
        server.transcription.view = () => ({ model: { state: 'ready' }, sessions: { chrome } });
        server.broadcastTranscription();
        await dash.waitForFunction(value => window.lastSpeech === value, text);
    };
    await stream('欢迎', false);
    await box.getByText('欢迎', { exact: true }).waitFor();
    const drafts = await box.evaluateHandle(el => {
        const values = [];
        const observer = new MutationObserver(() => values.push(el.querySelector('li span')?.textContent));
        observer.observe(el, { childList: true, subtree: true, characterData: true });
        return values;
    });
    await stream('欢迎大家来到我们的直播间', false);
    await box.getByText('欢迎大家来到我们的直播间', { exact: true }).waitFor();
    assert.ok(await drafts.evaluate(values => values.some(text => text?.startsWith('欢迎') && text.length > 2 && text.length < 12)));
    await stream('欢迎大家来到今天的直播间', true);
    await box.getByText('欢迎大家来到今天的直播间', { exact: true }).waitFor();
    assert.equal(await box.locator('li').count(), 1);
    assert.equal(await box.locator('.speech-draft').count(), 0);
    assert.doesNotMatch(await card.locator('.preview-chat').innerText(), /直播间/);
    const chat = await card.locator('.preview-feed').boundingBox();
    const speech = await box.boundingBox();
    assert.ok(speech.x > chat.x + chat.width && speech.width > chat.width && speech.height >= 155);
    await stream('新的一段', false, 25);
    await box.evaluate(el => { el.scrollTop = 0; });
    await card.locator('.speech-latest').waitFor();
    await stream('新的一段话', false, 25);
    assert.equal(await box.evaluate(el => el.scrollTop), 0);
    await card.locator('.speech-latest').click();
    assert.ok(await box.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 2));
    await card.locator('.preview-expand').click();
    await dash.locator('#previewFocus[open] .speech-text').waitFor();
    await dash.keyboard.press('Escape');
    await dash.emulateMedia({ reducedMotion: 'reduce' });
    await stream('减少动态效果时完整显示', false, 25);
    assert.equal(await box.locator('.speech-draft span').textContent(), '减少动态效果时完整显示');
    monitor.sessions.chrome.roomId = '102';
    server.broadcastSnapshot();
    await box.locator('li').first().waitFor({ state: 'detached' });
});

test('总控从单店扩到三店，切页、收起预览、刷新时持续识别，按房间检索和导出', {
    skip: !samples, timeout: 95000
}, async t => {
    const { dash, panel, server, contexts } = await setup(t, new SpeechModel(process.env.WA_ASR_MODEL));
    const card = i => panel.locator('article').nth(i);
    const line = i => card(i).locator('.speech-text li:not(.speech-draft)').first();
    await dash.locator('#startLive').click();
    await card(1).getByRole('button', { name: /开始转录/ }).click();
    await card(1).locator('.speech-draft').waitFor({ timeout: 18000 });
    assert.deepEqual(Object.keys(server.transcription.view().sessions), ['edge']);
    await panel.getByRole('button', { name: '全部转录' }).click();
    await panel.getByText('3 路转录中').waitFor();
    await dash.waitForFunction(() => document.querySelectorAll('.preview-card[data-state="playing"]').length === 3,
        undefined, { timeout: 23000 }).catch(async err => {
        t.diagnostic(await dash.locator('#livePreview').innerText());
        t.diagnostic(await panel.innerText());
        for (const context of contexts.values()) {
            t.diagnostic(JSON.stringify(await context.pages()[0].evaluate(() => {
                const video = document.querySelector('video');
                return { opens, paused: video?.paused, width: video?.videoWidth,
                    tracks: video?.srcObject?.getTracks().map(track => [track.kind, track.readyState]) };
            })));
        }
        throw err;
    });
    await dash.locator('#togglePreview').click();
    await dash.locator('#qianchuanTab').click();
    await dash.reload();
    await dash.locator('#liveTab').click();
    await panel.getByText('3 路转录中').waitFor();
    const expand = dash.locator('#togglePreview');
    if (await expand.getAttribute('aria-expanded') === 'false') await expand.click();
    for (let i = 0; i < 3; i++) {
        await line(i).waitFor({ timeout: 24000 });
        assert.equal(contexts.get(i).pages().length, 2);
        assert.equal(await contexts.get(i).pages()[0].evaluate(() => opens), 1);
        assert.equal(await card(i).locator('h3').innerText(), shops[i]);
        t.diagnostic(await card(i).innerText());
        const time = server.transcription.view().sessions[slots[i]].lines[0].startMs;
        assert.equal(await line(i).locator('time').textContent(), new Date(time + 28800000).toISOString().slice(11, 19));
    }
    const phrases = [/昨天|星期/, /第二种/, /频繁|频凡|频烦|平凡|记下来/];
    await Promise.all(phrases.map((hasText, i) => card(i).locator('.speech-text li:not(.speech-draft)')
        .filter({ hasText }).first().waitFor({ timeout: 28000 })));
    if (shots) {
        for (const [width, theme] of [[1440, 'sun'], [1024, 'dark'], [390, 'sun']]) {
            await dash.setViewportSize({ width, height: 1000 });
            await dash.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
            await panel.screenshot({ path: path.join(shots, 'speech-' + width + '.png') });
            assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 2));
        }
        await dash.setViewportSize({ width: 1440, height: 1000 });
    }
    await card(1).getByRole('button', { name: /停止转录/ }).click();
    await panel.getByText('2 路转录中').waitFor();
    await panel.getByRole('button', { name: '全部停止' }).click();
    await panel.getByRole('button', { name: '全部停止' }).waitFor({ state: 'hidden' });
    await panel.getByRole('button', { name: '转录记录' }).click();
    const dialog = dash.getByRole('dialog', { name: '转录记录' });
    await dialog.locator('option').nth(2).waitFor({ state: 'attached' });
    assert.equal(await dialog.locator('option').count(), 3);
    await dialog.locator('select').selectOption(server.transcription.view().sessions.edge.id);
    await dialog.locator('li').filter({ hasText: '第二种' }).first().waitFor();
    await dialog.getByRole('searchbox').fill('第二种');
    await dialog.locator('mark').first().waitFor();
    assert.doesNotMatch(await dialog.locator('ol').innerText(), /星期/);
    if (shots) await dialog.screenshot({ path: path.join(shots, 'history.png') });
    const download = dash.waitForEvent('download');
    await dialog.getByRole('button', { name: '导出 TXT' }).click();
    const file = await download;
    assert.match(file.suggestedFilename(), /101.*\.txt$/);
    const text = fs.readFileSync(await file.path(), 'utf8');
    assert.match(text, /chikoku鞋类旗舰店/);
    assert.match(text, /\d\d:\d\d:\d\d.*第二种/);
    assert.doesNotMatch(text, /星期|\u00b7/);
    await dash.keyboard.press('Escape');
    await dash.locator('#stopLive').click();
    await dash.reload();
    await panel.getByRole('button', { name: '转录记录' }).click();
    await dialog.locator('option').nth(2).waitFor({ state: 'attached' });
});
