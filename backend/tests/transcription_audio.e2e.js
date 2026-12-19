const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const { spawnSync } = require('node:child_process');
const { openAudio } = require('../src/collector/live-preview');
const { playerPage } = require('./transcription_fixture');

const source = 'https://compass.jinritemai.com/screen/live/shop?live_room_id=';

async function sample(input, frequency) {
    let frames = 0, crossings = 0;
    for (let i = 0; i < 30; i++) {
        await delay(80);
        const frame = await input.read();
        if (!frame) continue;
        const { samples, sampleRate, atMs } = frame;
        assert.ok(samples instanceof Int16Array);
        assert.ok(atMs <= Date.now() && atMs > Date.now() - 5000);
        assert.ok(samples.length <= sampleRate);
        for (let j = 1; j < samples.length; j++) {
            if (samples[j - 1] <= 0 && samples[j] > 0) ++crossings;
        }
        frames += samples.length / sampleRate;
        if (frames > 0.32) break;
    }
    assert.ok(frames > 0.3, '未获取到有效声音');
    assert.ok(Math.abs(crossings / frames - frequency) < 18, '期望 ' + frequency + 'Hz，实际 ' + crossings / frames);
}

test('静音的三个罗盘播放器频率互不影响，拒绝错房、商品页、无音轨，支持重连和取消', { timeout: 35000 }, async t => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true,
        args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling'] });
    t.after(() => browser.close());
    const frequencies = [240, 480, 750];
    const runs = await Promise.all([...frequencies, 0].map(async (hz, index) => {
        const page = await browser.newPage();
        const roomId = String(100 + index);
        await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: playerPage(hz) }));
        await page.goto(source + roomId + '#data');
        const controller = new AbortController();
        return { state: 'ready', page, roomId, controller, signal: controller.signal };
    }));
    const [a, b, c, mute] = runs;
    const inputs = await Promise.all([a, b, c].map(run => openAudio(run)));
    await Promise.all(inputs.map((input, i) => sample(input, frequencies[i])));
    await assert.rejects(openAudio(mute), /音轨/);
    assert.equal(await a.page.locator('video').evaluate(video => video.muted), true);
    assert.equal(await a.page.locator('video').evaluate(video => video.srcObject.getVideoTracks()[0].readyState), 'live');
    await a.page.reload();
    await assert.rejects(inputs[0].read());
    const restarted = await openAudio(a);
    await sample(restarted, 240);
    await a.page.evaluate(() => document.querySelector('#player span').click());
    await assert.rejects(restarted.read());
    await restarted.close();
    const reopened = await openAudio(a);
    await sample(reopened, 240);
    await reopened.close();
    await a.page.waitForSelector('#player video', { state: 'detached', timeout: 5000 });
    await b.page.goto(source + '101#product');
    await assert.rejects(inputs[1].read());
    await assert.rejects(openAudio(b), /直播/);
    await b.page.goto(source + '102#data');
    await assert.rejects(openAudio(b), /直播/);
    assert.equal(await b.page.evaluate(() => opens), 0);
    await sample(inputs[2], 750);
    c.controller.abort();
    await assert.rejects(inputs[2].read());
    await c.page.waitForSelector('#player video', { state: 'detached', timeout: 3000 });
});

test('编码视频并行取流时，释放第一个连接不能中断另一个连接的声音', { timeout: 24000 }, async t => {
    const clip = spawnSync('ffmpeg', [
        '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x240:r=12',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '6',
        '-c:v', 'libvpx', '-c:a', 'libopus', '-f', 'webm', 'pipe:1'
    ], { windowsHide: true });
    if (clip.error?.code === 'ENOENT') return t.skip('需要 FFmpeg 生成测试视频');
    assert.equal(clip.status, 0, clip.stderr?.toString());
    const browser = await chromium.launch({ channel: 'chrome', headless: true,
        args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const body = '<div class="playerWrap--test"><video autoplay muted loop src="data:video/webm;base64,' +
        clip.stdout.toString('base64') + '"></video></div>';
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body }));
    await page.goto(source + '101#data');
    const run = { state: 'ready', page, roomId: '101', signal: new AbortController().signal };
    const first = await openAudio(run);
    const second = await openAudio(run);
    await delay(400);
    await second.read();
    await sample(second, 440);
    await first.close();
    await second.read();
    await sample(second, 440);
    await delay(1350);
    const tail = await second.drain();
    assert.ok(tail.length >= 2);
    assert.ok(tail.every(frame => frame.samples.length <= frame.sampleRate));
    assert.ok(tail.reduce((n, frame) => n + frame.samples.length / frame.sampleRate, 0) > 1);
    await assert.rejects(second.read());
    await second.close();
});
