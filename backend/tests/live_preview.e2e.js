const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { CollectorServer } = require('../src/collector/server');

const shops = ['chikoku官方旗舰店', 'chikoku鞋类旗舰店', 'chikoku女鞋旗舰店'];
const slots = ['chrome', 'edge', 'firefox'];
const roomId = i => '712345678901234567' + i;
const compass = 'https://compass.jinritemai.com';

function roomPage(index) {
    return `<!doctype html><html lang="zh-CN"><body>
        <div class="commentsContainer--test"><button onclick="openLive()">打开直播</button></div>
        <video id="unrelated"></video>
        <div id="player"></div>
        <script>
            window.opens = 0;
            function openLive() {
                ++window.opens;
                if (location.hash !== '#data' || window.fail) return;
                const canvas = document.createElement('canvas');
                canvas.width = 216;
                canvas.height = 384;
                const brush = canvas.getContext('2d');
                function draw() {
                    brush.fillStyle = ['#29699b', '#904a62', '#146958'][${index}];
                    brush.fillRect(0, 0, 216, 384);
                    brush.fillStyle = '#fff';
                    brush.font = 'bold 36px sans-serif';
                    brush.fillText('0${index + 1}', 84, 190);
                    brush.fillRect(8, 340, Date.now() % 3000 / 15, 3);
                }
                draw();
                const timer = setInterval(draw, 60);
                const stream = canvas.captureStream(16);
                const audio = new AudioContext();
                const output = audio.createMediaStreamDestination();
                const tone = audio.createOscillator();
                tone.frequency.value = 160 + ${index * 100};
                tone.connect(output);
                tone.start();
                stream.addTrack(output.stream.getAudioTracks()[0]);
                player.innerHTML = '<span class="emergeButton--test"><svg><use href="#icon-guanbi"/></svg></span>' +
                    '<div class="playerWrap--test"><video muted autoplay playsinline></video></div>';
                const video = player.querySelector('video');
                video.srcObject = stream;
                player.firstChild.onclick = () => {
                    clearInterval(timer);
                    stream.getTracks().forEach(track => track.stop());
                    audio.close();
                    player.replaceChildren();
                };
            }
        </script></body></html>`;
}

test('总控同时解码三店音视频，弹幕分店去重，单独听音、放大、收起和换场都不增开标签', { timeout: 85000 }, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-preview-'));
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
                if (url.origin !== compass || route.request().resourceType() !== 'document') return route.abort();
                return route.fulfill({ contentType: 'text/html; charset=utf-8', body: roomPage(index) });
            });
            return context;
        },
        async discoverRoom(_, shop) { return { roomId: roomId(shops.indexOf(shop)), shop }; },
        async configurePage() {}
    };
    const server = new CollectorServer({ port: 0, settingsDir: dir, dataDir: dir, browserCollection: { liveChrome } });
    t.after(async () => {
        await browser.close();
        await new Promise(resolve => server.stop(resolve));
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, info) => err ? reject(err) : resolve(info)));
    const local = 'http://127.0.0.1:' + port;
    const dash = await browser.newPage({ viewport: { width: 1460, height: 1000 } });
    const errors = [];
    dash.on('pageerror', err => errors.push(err.message));
    await dash.route('**/*', route => new URL(route.request().url()).origin === local ? route.continue() : route.abort());
    await dash.goto(local);
    dash.setDefaultTimeout(12000);
    const panel = dash.locator('#livePreview');
    assert.equal(await panel.count(), 1);
    await dash.locator('#startLive').click();
    const active = () => dash.waitForFunction(() => {
        const videos = [...document.querySelectorAll('#livePreview video')];
        return videos.length === 3 && videos.every(v => v.videoWidth > 0 && !v.paused &&
            v.srcObject?.getAudioTracks().length && v.getVideoPlaybackQuality().totalVideoFrames >= 5) &&
            document.querySelectorAll('.preview-card[data-state="playing"]').length === 3;
    }, undefined, { timeout: 20000 });
    await active();
    const cards = panel.locator('.preview-card');
    const sound = index => cards.nth(index).locator('.preview-sound');
    const muted = () => panel.locator('video').evaluateAll(videos => videos.map(v => v.muted));
    assert.deepEqual(await muted(), [true, true, true]);
    const emit = (i, count) => {
        server._applyEvent({ eventType: 'LIVE_COMMENTS', roomId: roomId(i), shopName: shops[i],
            timestampIso: new Date().toISOString(), comments: Array.from({ length: count }, (_, j) => ({
                commentId: 'message-' + j, timestampMs: Date.now() - (count - j) * 1000,
                userNickname: '观众' + i + '\u00b7' + j, content: j === 0 ? '<img onerror="bad">' : ['有其他颜色吗', '这款有 37 码吗', '收到啦'][i]
            })) });
        server.broadcastSnapshot();
    };
    for (const [i, shop] of shops.entries()) {
        assert.equal(contexts.get(i).pages().length, 2);
        assert.deepEqual(await Promise.all(contexts.get(i).pages().map(p => p.evaluate(() => window.opens))), [1, 0]);
        const card = cards.nth(i);
        assert.equal(await card.locator('h3').innerText(), shop);
        emit(i, 9);
        emit(i, 9);
        const list = card.locator('.preview-chat');
        await list.locator('li').nth(8).waitFor();
        assert.equal(await list.locator('li').count(), 9);
        assert.equal(await list.locator('img').count(), 0);
        assert.ok((await list.textContent()).includes('观众' + i + ' 8'));
        assert.doesNotMatch(await list.textContent(), /\u00b7/);
    }
    if (process.env.WA_PREVIEW_SHOTS) {
        for (const [width, theme] of [[1460, 'sun'], [1120, 'dark'], [390, 'sun']]) {
            await dash.setViewportSize({ width, height: 1000 });
            await dash.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
            await panel.screenshot({ path: path.join(process.env.WA_PREVIEW_SHOTS, 'preview-' + width + '.png') });
        }
        await dash.setViewportSize({ width: 1460, height: 1000 });
    }
    await sound(0).click();
    assert.deepEqual(await muted(), [false, true, true]);
    await sound(2).click();
    assert.deepEqual(await muted(), [true, true, false]);
    await cards.nth(1).locator('.preview-expand').click();
    await panel.locator('dialog[open] video').waitFor();
    await dash.keyboard.press('Escape');
    await panel.locator('dialog[open]').waitFor({ state: 'detached' });
    await active();
    const chat = cards.first().locator('.preview-chat');
    await chat.evaluate(el => { el.scrollTop = 0; });
    emit(0, 10);
    await cards.first().locator('.preview-latest').click();
    assert.ok(await chat.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 3));
    await dash.locator('#togglePreview').click();
    for (const ctx of contexts.values()) await ctx.pages()[0].waitForSelector('#player video', { state: 'detached' });
    await dash.locator('#togglePreview').click();
    await active();
    assert.deepEqual(await muted(), [true, true, true]);
    await contexts.get(1).pages()[0].reload();
    await dash.waitForFunction(() => document.querySelectorAll('.preview-card[data-state="playing"]').length < 3);
    await active();
    await server.liveMonitor.stop(slots[0]);
    server.broadcastSnapshot();
    await dash.waitForFunction(() => document.querySelectorAll('.preview-card[data-state="playing"]').length === 2);
    assert.equal(await cards.first().locator('video').evaluate(v => v.srcObject), null);
    assert.equal(await cards.first().locator('li').count(), 0);
    assert.deepEqual(errors, []);
});
