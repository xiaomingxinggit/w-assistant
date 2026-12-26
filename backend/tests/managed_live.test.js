const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { CollectorServer } = require('../src/collector/server');
const { openAudio } = require('../src/collector/live-preview');

const shops = ['chikoku官方旗舰店', 'chikoku鞋类旗舰店', 'chikoku女鞋旗舰店'];
const slots = ['chrome', 'edge', 'firefox'];

async function fixture(t, { restored = [], embedded, ...overrides } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-live-'));
    const launches = [];
    const captures = [];
    const drivers = {
        async launchPersistentContext(profile, options) {
            const pages = [];
            const context = Object.assign(new EventEmitter(), {
                pages: () => pages.filter(page => !page.closed),
                async newPage() {
                    const page = Object.assign(new EventEmitter(), {
                        url: () => page.location || 'about:blank',
                        isClosed: () => !!page.closed,
                        async goto(url) { page.location = url; },
                        async bringToFront() {},
                        async close() { page.closed = true; page.emit('close'); }
                    });
                    pages.push(page);
                    return page;
                },
                async close() {
                    for (const page of context.pages()) await page.close();
                    context.closed = true;
                    context.emit('close');
                }
            });
            for (const url of restored) await (await context.newPage()).goto(url);
            await context.newPage();
            launches.push({ profile, options, context });
            return context;
        },
        async login() {},
        async selectShop(_, shop) { return shop; },
        async discoverRoom(_, shop) { return { roomId: String(100 + shops.indexOf(shop)), shop }; },
        async configurePage() {},
        listenLiveData(page, data) {
            captures.push({ page, ...data });
            return { ready: () => true, stop() {} };
        },
        ...overrides
    };
    const server = new CollectorServer({ port: 0, dataDir: dir, settingsDir: dir, browserCollection: { liveChrome: drivers, embedded } });
    t.after(async () => {
        await new Promise(resolve => server.stop(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const { port } = await new Promise((resolve, reject) => server.start((err, address) => err ? reject(err) : resolve(address)));
    const local = 'http://127.0.0.1:' + port;
    async function post(body, status = 200) {
        const response = await fetch(local + '/api/control/live-monitor', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Origin: local }, body: JSON.stringify(body)
        });
        assert.equal(response.status, status);
        return response.json();
    }
    const view = () => server.liveMonitor.view();
    const until = async (state, slot) => {
        for (let i = 0; i < 100; i++) {
            if ((slot ? [slot] : slots).every(id => view().sessions[id].state === state)) return;
            await delay(5);
        }
        assert.fail('等待 ' + state + ' 超时，' + JSON.stringify(view().sessions));
    };
    return { launches, captures, local, server, post, until, view, drivers };
}

test('内置监控按店复用登录组，预览与音轨复用数据页，手动房间使用独立槽位', async t => {
    const embedded = {}, opened = [], shown = [], resumed = [], closed = [];
    const { drivers, post, until, view, server } = await fixture(t, { embedded });
    const createContext = drivers.launchPersistentContext;
    drivers.launchPersistentContext = () => assert.fail('内置模式不得启动宿主浏览器');
    embedded.open = async (profile, signal) => {
        signal.throwIfAborted();
        const context = await createContext(profile);
        const page = context.pages()[0];
        opened.push(profile);
        return {
            context, page,
            show(tab) { assert.equal(tab, page); shown.push(profile); },
            resume() { resumed.push(profile); },
            async close() { closed.push(profile); await context.close(); }
        };
    };
    await post({ action: 'initialize', browser: 'chrome' });
    await until('initialized', 'chrome');
    assert.equal(view().embedded, true);
    assert.deepEqual(shown, [shops[0]]);
    assert.deepEqual(resumed, [shops[0]]);
    await post({ action: 'start', browser: 'chrome' });
    await until('ready', 'chrome');
    assert.equal(view().sessions.chrome.monitorTabs, 2);
    assert.deepEqual(opened, [shops[0]]);
    const run = server.liveMonitor.runs.get('chrome');
    let handles = 0;
    run.page.evaluateHandle = async () => {
        handles++;
        const player = { open: () => ({ answer: 'local-answer' }), listen: () => true, close() {}, stop() {},
            read: () => ({ sampleRate: 16000, atMs: 25, pcm: 'AQACAA==' }) };
        return { async evaluate(fn, arg) { return fn(player, arg); }, async dispose() {} };
    };
    const offer = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=recvonly\r\n';
    const input = { action: 'open', browser: 'chrome', roomId: '100', id: '36daab84-d9b5-4906-a680-65917682d70a', offer };
    assert.deepEqual(await server.liveMonitor.preview(input, new AbortController().signal), { answer: 'local-answer' });
    const audio = await openAudio(run);
    assert.deepEqual([...(await audio.read()).samples], [1, 2]);
    await audio.close();
    assert.equal(handles, 1);
    const { config } = view();
    await post({ action: 'save', config: { ...config, shops: { ...config.shops, chrome: '' },
        rooms: { ...config.rooms, chrome: '501' } } });
    await post({ action: 'start', browser: 'chrome' });
    await until('ready', 'chrome');
    assert.deepEqual(opened, [shops[0], 'slot-1']);
    assert.equal(run.signal.aborted, true);
    await post({ action: 'stop' });
    assert.deepEqual(closed, opened);
});

test('内置页面不可用时不回退到宿主 Chrome', async t => {
    const { post, until, launches, view } = await fixture(t, {
        embedded: { async open() { throw new Error('内置页面不可用'); } }
    });
    await post({ action: 'start', browser: 'edge' });
    await until('error', 'edge');
    assert.equal(launches.length, 0);
    assert.match(view().sessions.edge.message, /内置/);
});

test('直播预览仅允许本地同源总控和当前房间，拒绝外部地址、旧场次及任意页面', async t => {
    const { local, post, until, launches, captures, view } = await fixture(t);
    const url = local + '/api/control/live-preview';
    const id = '36daab84-d9b5-4906-a680-65917682d70a';
    const offer = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n' +
        'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=recvonly\r\n';
    const input = { action: 'open', browser: 'chrome', roomId: '100', id, offer };
    const request = (body, origin = local, type = 'application/json') => fetch(url, {
        method: 'POST', headers: { 'content-type': type, origin }, body: JSON.stringify({ ...input, ...body })
    });
    assert.equal((await fetch(url)).status, 405);
    const foreign = await request({}, 'https://outside.example');
    assert.equal(foreign.status, 403);
    assert.equal(foreign.headers.get('access-control-allow-origin'), null);
    assert.equal((await request({}, local, 'text/plain')).status, 415);
    assert.equal((await request({ offer: 'x'.repeat(33000) })).status, 413);
    assert.equal((await request({})).status, 400);
    await post({ action: 'start', browser: 'chrome' });
    await until('ready', 'chrome');
    assert.equal(view().preview, true);
    const [data, products] = launches[0].context.pages();
    let opens = 0;
    data.evaluateHandle = async () => { ++opens; throw new Error('secret-url'); };
    products.evaluateHandle = async () => { assert.fail('不能获取商品页播放器'); };
    for (const invalid of [
        { id: '1' }, { browser: 'edge' }, { roomId: '101' }, { roomId: 100 }, { url: 'https://outside.example/' },
        { offer: offer + 'a=candidate:101 1 udp 10 192.0.2.2 9 typ host\r\n' },
        { offer: offer + 'c=IN IP4 192.0.2.2\r\n' }, { offer: offer.replace('recvonly', 'sendrecv') }
    ]) assert.equal((await request(invalid)).status, 400);
    assert.equal(opens, 0);
    const failed = await request({});
    assert.equal(failed.status, 400);
    assert.doesNotMatch(await failed.text(), /secret-url/);
    assert.equal(opens, 1);
    const valid = data.url();
    for (const alias of ['room_id', 'roomId', 'live_room_id']) {
        data.location = valid.replace('#data', '&' + alias + '=999#data');
        assert.equal((await request({})).status, 400);
        assert.equal(opens, 1);
    }
    data.location = products.url();
    assert.equal((await request({})).status, 400);
    assert.equal(opens, 1);
    assert.equal(view().sessions.chrome.state, 'ready');
    captures[0].onEvent({ eventType: 'LIVE_COMMENTS', roomId: '100', timestampIso: new Date().toISOString(),
        comments: [{ content: '店内消息', userNickname: '测试观众' }] });
    const rooms = origin => fetch(local + '/api/rooms', { headers: { origin } }).then(r => r.text());
    assert.match(await rooms(local), /店内消息/);
    assert.doesNotMatch(await rooms('https://outside.example'), /店内消息|测试观众/);
    await post({ action: 'stop' });
    assert.equal((await request({ action: 'close', offer: undefined })).status, 200);
    assert.equal((await request({})).status, 400);
});

test('恢复的旧大屏不重复打开，专用窗口内的其他页面保持原样', async t => {
    const other = 'https://fxg.jinritemai.com/ffa/mshop/homepage/index';
    const screen = 'https://compass.jinritemai.com/screen/live/shop?live_room_id=123';
    const { launches, post, until } = await fixture(t, { restored: [other, screen + '#data', screen + '#product'] });
    await post({ action: 'start', browser: 'chrome' });
    await until('ready', 'chrome');
    const urls = launches[0].context.pages().map(page => page.url());
    assert.equal(urls.length, 3);
    assert.ok(urls.includes(other));
    assert.ok(!urls.some(url => url.startsWith(screen)));
});

test('三个专用目录登录后复用，重复启动只开六页，停止后拒绝迟到数据并保留目录', async t => {
    const { launches, captures, server, post, until, view, local } = await fixture(t);
    assert.deepEqual(Object.values(view().config.shops), shops);
    await Promise.all([post({ action: 'initialize' }), post({ action: 'initialize' })]);
    await until('initialized');
    assert.equal(new Set(launches.map(item => item.profile)).size, 3);
    const directories = launches.map(item => item.profile);
    for (const { context, options } of launches) {
        assert.equal(context.pages().length, 1);
        assert.equal(options.channel, 'chrome');
        assert.equal(options.headless, false);
    }
    await Promise.all([post({ action: 'start' }), post({ action: 'start' })]);
    await until('ready');
    assert.equal(launches.length, 3);
    for (const { context } of launches) {
        assert.deepEqual(context.pages().map(page => new URL(page.url()).hash), ['#data', '#product']);
    }
    assert.equal(captures.length, 6);
    assert.deepEqual(Object.values(view().sessions).map(session => session.monitorTabs), [2, 2, 2]);
    const publish = () => {
        for (const capture of captures.filter(item => item.role === 'metrics')) {
            capture.onEvent({ eventType: 'CORE_METRICS', shopName: capture.shop, roomId: capture.roomId,
                timestampIso: new Date().toISOString(), gmv_amount_yuan: 123 });
        }
    };
    publish();
    assert.equal(server.calculator.rooms.size, 3);
    const legacy = await fetch(local + '/api/stream/events', {
        method: 'POST', body: JSON.stringify({ roomId: '1234', eventType: 'CORE_METRICS', timestampIso: new Date().toISOString() })
    });
    assert.equal((await legacy.json()).applied, 0);
    assert.equal((await fetch(local + '/douyin_sentinel.user.js')).status, 404);
    assert.equal((await fetch(local + '/api/control/browser-setup')).status, 404);
    await post({ action: 'stop' });
    await until('idle');
    assert.ok(launches.every(item => item.context.closed));
    server.calculator.rooms.clear();
    publish();
    assert.equal(server.calculator.rooms.size, 0);
    await post({ action: 'start' });
    await until('ready');
    assert.deepEqual(launches.slice(3).map(item => item.profile), directories);
});

test('登录等待时启动不会重开窗口，关闭取消等待中的任务', async t => {
    const { launches, post, until } = await fixture(t, {
        login: (_, { signal }) => delay(60000, null, { signal })
    });
    await post({ action: 'initialize' });
    await until('login');
    await post({ action: 'start' });
    assert.equal(launches.length, 3);
    await post({ action: 'stop' });
    await until('idle');
    assert.ok(launches.every(item => item.context.closed));
    await post({ action: 'stop', browser: 'all' }, 400);
    await post({ action: 'initialize', profile: '../' }, 400);
});

test('单店丢失标签只重试本店，其他店保持原窗口和连接', async t => {
    const { launches, post, until, view } = await fixture(t);
    await post({ action: 'start' });
    await until('ready');
    await launches[0].context.pages()[1].close();
    await until('error', 'chrome');
    await post({ action: 'start' });
    await until('ready');
    assert.equal(launches.length, 4);
    assert.equal(launches[3].profile, launches[0].profile);
    assert.deepEqual(launches.map(i => i.context.pages().length), [0, 2, 2, 2]);
    const config = view().config;
    await post({ action: 'save', config: { ...config, products: false } });
    await post({ action: 'start' });
    await until('ready');
    assert.equal(launches.reduce((n, i) => n + i.context.pages().length, 0), 3);
});

test('同一房间不会绑定到两家店，页面与指定店铺不一致时拒绝接入', async t => {
    const { launches, post, until, view } = await fixture(t, {
        discoverRoom: async (_, shop) => ({ roomId: '111', shop: shop === shops[2] ? shops[0] : shop })
    });
    await post({ action: 'start' });
    await until('error', 'firefox');
    assert.match(view().sessions.firefox.message, /店铺/);
    assert.deepEqual(Object.values(view().sessions).map(session => session.state).sort(), ['error', 'error', 'ready']);
    assert.equal(launches.filter(i => i.context.pages().length === 2).length, 1);
});

test('手动房间的转录保存当前房间返回的店名，不改变原监控目标', async t => {
    const { captures, post, until, view, server } = await fixture(t);
    const config = view().config;
    await post({ action: 'save', config: { ...config, shops: { ...config.shops, chrome: '' },
        rooms: { ...config.rooms, chrome: '501' } } });
    await post({ action: 'start', browser: 'chrome' });
    await until('ready', 'chrome');
    const send = (roomId, shopName) => captures[0].onEvent({ eventType: 'CORE_METRICS', roomId, shopName,
        timestampIso: new Date().toISOString(), gmv_amount_yuan: 88 });
    send('502', '其他店');
    const service = server.transcription;
    service.model = { view: () => ({ state: 'ready' }), async verify() {}, cancel() {} };
    const connected = Promise.withResolvers();
    service.open = async () => {
        connected.resolve();
        return { async read() {}, async drain() { return []; }, async close() {} };
    };
    service.recognizer = { async finish() { return [{ startMs: 100, endMs: 400, text: '欢迎', final: true }]; }, close() {} };
    service.start([{ browser: 'chrome', roomId: '501' }]);
    await connected.promise;
    send('501', '目标店铺');
    await service.stop();
    assert.equal((await service.store.list())[0].shop, '目标店铺');
    assert.equal(view().sessions.chrome.changed, false);
    assert.equal(view().config.shops.chrome, '');
});
