const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const renderer = path.resolve(__dirname, '../src/presentation/renderer');
const read = file => fs.readFileSync(path.join(renderer, file), 'utf8');
const html = read('index.html').replace('<!--PERFORMANCE_WORKSPACE-->', read('performance/view.html'));
const endpoint = '/api/qianchuan/collection';
const settings = '/api/settings/playwright';
const shops = ['chikoku鞋类旗舰店', 'chikoku女鞋旗舰店', 'chikoku官方旗舰店'];
const idle = { id: '', state: 'idle', job: null, shop: '', shopIndex: 0, total: 3, message: '', revision: 0 };
const flush = () => new Promise(resolve => setImmediate(resolve));

class Element extends EventTarget {
    value = '';
    dataset = {};
    textContent = '';
    attributes = new Map();
    children = [];
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    removeAttribute(name) { this.attributes.delete(name); }
    hasAttribute(name) { return this.attributes.has(name); }
    toggleAttribute(name, on) { if (on) this.setAttribute(name, ''); else this.removeAttribute(name); }
    focus() {}
    emit(event) { this.dispatchEvent(new Event(event)); }
    showModal() { this.open = true; }
    close() { this.open = false; this.emit('close'); }
    cloneNode() { return new Element(); }
    closest() { return this.parent; }
    querySelector(key) {
        if (key === '[data-wp-file-name]') return this.children.find(c => 'wpFileName' in c.dataset);
        return new Element();
    }
    append(...items) { items.forEach(item => { item.parent = this; this.children.push(item); }); }
    replaceChildren(...items) { this.children = []; this.append(...items); }
}

async function dashboard(reply, { electron = false, performance = false } = {}) {
    const elements = new Map([...html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)].map(([tag, id]) => {
        const element = new Element();
        element.id = id;
        for (const [, key, value] of tag.matchAll(/(role|aria-controls|aria-selected)="([^"]+)"/g)) element.setAttribute(key, value);
        element.hidden = /\shidden\b/.test(tag);
        element.disabled = /\sdisabled\b/.test(tag);
        element.value = tag.match(/\bvalue="([^"]*)"/)?.[1] || '';
        return [id, element];
    }));
    const get = id => elements.get(id);
    get('feishuResourceTemplate').content = { firstElementChild: new Element() };
    const timers = new Set();
    const requests = [];
    const downloads = [];
    const archives = [];
    const window = new EventTarget();
    if (electron) window.electronAPI = { platform: 'win32' };
    window.addEventListener('qianchuan:archive', e => archives.push(e.detail));
    const context = vm.createContext({
        window, HTMLElement: Element, Event, CustomEvent, AbortController, AbortSignal,
        document: {
            title: 'w-小助手后台', getElementById: get, addEventListener() {},
            createElement(tag) {
                if (tag === 'a') return { click() { downloads.push({ name: this.download, file: this.href }); } };
                return new Element();
            }
        },
        crypto: { randomUUID }, URLSearchParams, Blob,
        URL: class extends URL { static createObjectURL(blob) { return blob; } static revokeObjectURL() {} },
        Date: class extends Date { static now() { return Date.parse('2026-12-31T16:05:00Z'); } },
        setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
        async fetch(url, { method = 'GET', body } = {}) {
            const payload = body && JSON.parse(body);
            requests.push({ method, url, payload });
            if (url === '/api/settings/feishu') return Response.json({ appId: 'cli_test', hasAppSecret: true, resources: [] });
            const data = await reply(url, method, payload);
            return data instanceof Response ? data : Response.json(data);
        }
    });
    for (const [, file] of html.matchAll(/<script src="\/(settings|verification|collection)\.js"/g)) {
        vm.runInContext(read(file + '.js'), context);
    }
    if (performance) {
        const panel = get('performancePanel');
        panel.querySelector = selector => get(selector.slice(1));
        panel.querySelectorAll = selector => selector === '.wp-tabs [role="tab"]'
            ? [...elements.values()].filter(item => item.id.startsWith('wp-') && item.getAttribute('role') === 'tab')
            : [];
        context.File = File;
        context.ResizeObserver = context.MutationObserver = class { observe() {} };
        vm.runInContext(read('performance/calculation.js'), context);
        vm.runInContext(read('performance/workspace.js'), context);
    }
    const emit = async (id, event = 'click') => {
        assert.ok(get(id), 'Missing control ' + id);
        get(id).emit(event);
        await flush();
    };
    const change = async (id, value) => {
        get(id).value = value;
        await emit(id, 'input');
        await emit(id, 'change');
    };
    const tick = async () => {
        for (const fn of [...timers]) {
            timers.delete(fn);
            fn();
        }
        await flush();
    };
    await flush();
    return { get, emit, change, tick, requests, archives, downloads, document: context.document };
}

test('千川在弹窗和总控提醒滑块，恢复自动撤下，关闭弹窗后仍可停止等待', async () => {
    let task = { ...idle, state: 'running', id: 'job-1', waitingForVerification: true,
        job: { type: 'performance', startDate: '2026-12-01', endDate: '2026-12-02' },
        message: '遇到滑块验证码，请在 Chrome 完成千川验证' };
    const { get, emit, tick, requests, document } = await dashboard(url =>
        url.endsWith('/stop') ? { ...task, state: 'stopping' } : task);
    assert.equal(get('verificationNotice').hidden, false);
    assert.match(get('verificationTitle').textContent, /千川.*滑块验证码/);
    assert.match(get('verificationHint').textContent, /Chrome.*千川/);
    await emit('openPerformanceCollection');
    assert.equal(get('collectionState').textContent, '等待验证');
    assert.match(get('collectionMessage').textContent, /滑块验证码/);
    await emit('closeCollection');
    task = { ...task, waitingForVerification: false, message: '正在核对账户' };
    await tick();
    assert.ok(get('verificationNotice').hidden);
    assert.equal(document.title, 'w-小助手后台');
    task = { ...task, waitingForVerification: true };
    await tick();
    await emit('verificationStop');
    assert.deepEqual(requests.at(-1), { method: 'POST', url: endpoint + '/stop', payload: { id: task.id } });
    assert.ok(get('verificationNotice').hidden);
});

test('连接设置只提交 Token 变更，保留飞书草稿，切换或失败后清空 Token 输入', async () => {
    let saved = { profile: 'Profile 7', hasToken: true };
    const { get, emit, change, requests } = await dashboard((url, method, patch) => {
        if (url === endpoint) return idle;
        if (url === settings + '/test') return { ok: true };
        if (method === 'PATCH') {
            if (patch.token === 'invalid-draft') return Response.json({ error: 'invalid-draft' }, { status: 400 });
            saved = { ...saved, hasToken: !patch.clearToken };
        }
        return saved;
    });
    await emit('openSettings');
    await change('feishuAppId', 'cli_edited');
    await emit('playwrightCategory');
    assert.equal(get('feishuSettingsForm').hidden, true);
    assert.equal(get('playwrightPairing').textContent, '已配置');
    assert.equal(get('playwrightToken').value, '');
    await change('playwrightToken', 'discard-me');
    assert.ok(get('testPlaywright').disabled);
    await emit('feishuCategory');
    assert.equal(get('feishuSettingsForm').hidden, false);
    assert.equal(get('feishuAppId').value, 'cli_edited');
    assert.equal(get('playwrightToken').value, '');
    await emit('playwrightCategory');
    await change('playwrightToken', 'invalid-draft');
    await emit('playwrightSettingsForm', 'submit');
    assert.deepEqual(requests.at(-1).payload, { token: 'invalid-draft' });
    assert.equal(get('playwrightToken').value, '');
    assert.equal(get('playwrightStatus').dataset.state, 'error');
    assert.doesNotMatch(get('playwrightStatus').textContent, /invalid-draft|Chrome 配置/);
    const assignment = 'PLAYWRIGHT_MCP_EXTENSION_TOKEN=' + 'synthetic'.repeat(4);
    await change('playwrightToken', assignment);
    await emit('playwrightSettingsForm', 'submit');
    assert.deepEqual(requests.at(-1), {
        method: 'PATCH', url: settings, payload: { token: assignment }
    });
    assert.equal(get('playwrightToken').value, '');
    await emit('playwrightClearToken');
    await emit('playwrightSettingsForm', 'submit');
    assert.deepEqual(requests.at(-1).payload, { clearToken: true });
    assert.ok(get('playwrightClearToken').hidden);
    await emit('testPlaywright');
    assert.deepEqual(requests.at(-1), { method: 'POST', url: settings + '/test', payload: {} });
    assert.equal(get('playwrightStatus').dataset.state, 'success');
    await change('playwrightToken', 'close-me');
    await emit('closeSettings');
    assert.equal(get('playwrightToken').value, '');
});

test('切换后重新打开自动采集，乘方商品默认商品统计，业绩汇总默认直播业绩', async () => {
    const { get, emit, change, requests } = await dashboard(() => idle, { electron: true });
    assert.equal(get('openProductCollection').textContent, '自动采集');
    await emit('openProductCollection');
    await change('collectionAudience', 'full');
    await change('collectionConcurrency', '4');
    await emit('collectionPerformance');
    await emit('closeCollection');
    await emit('openProductCollection');
    assert.equal(get('collectionProducts').attributes.get('aria-pressed'), 'true');
    assert.equal(get('collectionProductFields').hidden, false);
    assert.equal(get('collectionLiveFields').hidden, true);
    assert.equal(get('collectionAudience').value, 'groups');
    assert.equal(get('collectionConcurrency').value, '10');
    assert.equal(get('exportCollectionJson').hidden, false);
    await emit('closeCollection');
    await emit('openPerformanceCollection');
    await emit('collectionProducts');
    await emit('closeCollection');
    await emit('openPerformanceCollection');
    assert.equal(get('collectionPerformance').attributes.get('aria-pressed'), 'true');
    assert.equal(get('collectionLiveFields').hidden, false);
    assert.equal(get('collectionProductFields').hidden, true);
    assert.equal(get('exportCollectionCsv').hidden, false);
    assert.ok(requests.every(request => request.method === 'GET'));
});

test('products default to three Beijing days across a year boundary and send a separate archive day', async () => {
    const { get, emit, change, requests } = await dashboard((url, method, job) =>
        method === 'GET' ? idle : { ...idle, id: 'job1', state: 'running', job });
    await emit('openProductCollection');
    assert.ok(get('collectionDialog').open);
    assert.equal(get('collectionDate').value, '2027-01-01');
    assert.equal(get('collectionStartDate').value, '2026-12-30');
    assert.equal(get('collectionEndDate').value, '2027-01-01');
    assert.equal(get('collectionConcurrency').value, '10');
    await change('collectionDate', '2026-12-01');
    assert.equal(get('collectionStartDate').value, '2026-11-29');
    await change('collectionEndDate', '2026-12-02');
    await emit('collectionForm', 'submit');
    assert.equal(requests.filter(r => r.method === 'POST').length, 0);
    await change('collectionEndDate', '2026-11-30');
    await change('collectionAudience', 'full');
    await change('collectionConcurrency', '4');
    await emit('collectionForm', 'submit');
    assert.deepEqual(requests.at(-1), { method: 'POST', url: endpoint + '/start', payload: {
        type: 'products', date: '2026-12-01', startDate: '2026-11-29', endDate: '2026-11-30',
        concurrency: 4, audienceScope: 'full'
    } });
    assert.ok(get('collectionStart').hidden);
    assert.equal(get('collectionStop').hidden, false);
});

test('业绩汇总只保留一组切换，自动采集紧跟切换栏且位于表单外', () => {
    const view = read('performance/view.html');
    assert.equal(view.match(/id="openPerformanceCollection"/g)?.length, 1);
    assert.equal(view.match(/role="tablist"/g)?.length, 1);
    const controls = view.slice(0, view.indexOf('<form'));
    assert.match(controls, /role="tablist"[\s\S]*?兼职计费<\/button>\s*<\/div>\s*<button type="button"[^>]+id="openPerformanceCollection"[^>]*>自动采集<\/button>/);
});

test('两种汇总方式共用计算表单和暂存区，兼职计费独立展示且可以切回', async () => {
    const { get, emit } = await dashboard(() => idle, { performance: true });
    for (const id of ['wp-stores-tab', 'wp-parttime-tab', 'wp-report-tab', 'wp-parttime-tab', 'wp-stores-tab']) {
        await emit(id);
        const partTime = id === 'wp-parttime-tab';
        assert.equal(get('wp-parttime').hidden, !partTime);
        for (const control of ['wp-report', 'wp-vault', 'openPerformanceCollection']) {
            assert.equal(get(control).hidden, partTime);
        }
        const selected = ['wp-report-tab', 'wp-stores-tab', 'wp-parttime-tab']
            .filter(key => get(key).getAttribute('aria-selected') === 'true');
        assert.deepEqual(selected, [id]);
        assert.equal(get(partTime ? 'wp-parttime' : 'wp-report').getAttribute('aria-labelledby'), id);
    }
});

test('任务结束后，业绩汇总和乘方商品的入口都恢复为自动采集', async () => {
    const job = { type: 'performance', startDate: '2027-01-01', endDate: '2027-01-01' };
    let task = { ...idle, id: 'performance', job, state: 'running' };
    const { get, tick } = await dashboard(() => task);
    assert.match(get('openPerformanceCollection').textContent, /采集中/);
    task = { ...task, state: 'completed' };
    await tick();
    assert.equal(get('openPerformanceCollection').textContent, '自动采集');
    assert.equal(get('openProductCollection').textContent, '自动采集');
});

test('performance includes next month day one for historical months and rejects more than 32 days', async () => {
    const { get, emit, change, requests } = await dashboard((url, method, job) =>
        method === 'GET' ? idle : { ...idle, id: 'job2', state: 'running', job });
    await emit('openPerformanceCollection');
    assert.equal(get('collectionMonth').value, '2027-01');
    assert.equal(get('collectionLiveEnd').value, '2027-01-01');
    await change('collectionMonth', '2026-12');
    assert.equal(get('collectionLiveStart').value, '2026-12-01');
    assert.equal(get('collectionLiveEnd').value, '2027-01-01');
    await change('collectionLiveStart', '2026-11-30');
    await emit('collectionForm', 'submit');
    assert.equal(requests.filter(r => r.method === 'POST').length, 0);
    await change('collectionLiveStart', '2026-12-01');
    await emit('collectionForm', 'submit');
    assert.deepEqual(requests.at(-1).payload, { type: 'performance', startDate: '2026-12-01', endDate: '2027-01-01' });
});

test('paused jobs take precedence, resume by ID and refresh once per archive change even after close', async () => {
    const job = { type: 'performance', startDate: '2026-10-01', endDate: '2026-10-08' };
    let task = { ...idle, job, state: 'paused', id: 'live', shop: shops[1], shopIndex: 1, message: '登录\u00b7失效' };
    const { get, emit, tick, requests, archives } = await dashboard(url => {
        if (url === endpoint + '/resume') task = { ...task, state: 'running', message: '采集中' };
        return task;
    });
    await emit('openProductCollection');
    assert.equal(get('collectionLiveStart').value, job.startDate);
    assert.match(get('collectionMessage').textContent, /登录 失效/);
    assert.match(get('collectionShop').textContent, /2.*3.*chikoku女鞋旗舰店/);
    assert.equal(get('collectionResume').hidden, false);
    await emit('collectionResume');
    assert.deepEqual(requests.at(-1), { method: 'POST', url: endpoint + '/resume', payload: { id: 'live' } });
    await emit('closeCollection');
    task = { ...task, revision: 1 };
    await tick();
    await tick();
    assert.equal(archives.length, 1);
    task = { ...task, revision: 2, state: 'completed', message: '已完成' };
    await tick();
    assert.deepEqual(JSON.parse(JSON.stringify(archives)), [job, job]);
    assert.equal(requests.filter(r => r.method === 'POST').length, 1);
    await emit('openPerformanceCollection');
    assert.equal(get('collectionStart').hidden, false);
    assert.equal(archives.length, 2);
});

test('stop waits for the server before allowing another job and never resumes automatically', async () => {
    let task = { ...idle, state: 'running', id: 'current', job: {
        type: 'products', date: '2026-12-01', startDate: '2026-11-29', endDate: '2026-12-01',
        concurrency: 10, audienceScope: 'groups'
    } };
    const { get, emit, tick, requests } = await dashboard(url => {
        if (url === endpoint + '/stop') task = { ...task, state: 'stopping' };
        return task;
    });
    await emit('openPerformanceCollection');
    await emit('collectionStop');
    assert.deepEqual(requests.at(-1), { method: 'POST', url: endpoint + '/stop', payload: { id: 'current' } });
    assert.ok(get('collectionStart').hidden);
    assert.ok(get('collectionStop').disabled);
    task = { ...task, state: 'stopped' };
    await tick();
    assert.equal(get('collectionStart').hidden, false);
    assert.ok(get('collectionResume').hidden);
});

test('a rejected start checks for another active job immediately and ignores a late idle response', async () => {
    const pending = Promise.withResolvers();
    let reload = false;
    let started = false;
    const { get, emit, tick } = await dashboard((url, method) => {
        if (method === 'POST') {
            started = true;
            return Response.json({ error: '已有任务' }, { status: 409 });
        }
        if (started) return {
            ...idle, id: 'other', state: 'running', warnings: ['部分人群缺失'],
            job: { type: 'performance', startDate: '2026-11-01', endDate: '2026-12-01', date: '2026-11-01' }
        };
        return reload ? pending.promise : idle;
    });
    await emit('openProductCollection');
    reload = true;
    await tick();
    await emit('collectionForm', 'submit');
    pending.resolve(idle);
    await flush();
    assert.equal(get('collectionStop').hidden, false);
    assert.equal(get('collectionStart').hidden, true);
    assert.equal(get('collectionWarnings').textContent, '部分人群缺失');
    assert.equal(get('collectionLiveStart').value, '2026-11-01');
});

test('从采集窗口打开连接设置只显示 Token，撤销清除后不提交改动', async () => {
    const { emit, requests, get } = await dashboard(url =>
        url === endpoint ? idle : { profile: 'Profile 14', hasToken: true });
    await emit('openProductCollection');
    await emit('openCollectionSettings');
    assert.equal(requests.some(r => r.url.includes('feishu')), false);
    assert.equal(get('playwrightSettingsForm').hidden, false);
    assert.equal(get('playwrightProfile'), undefined);
    assert.equal(get('playwrightClearToken').hidden, false);
    await emit('playwrightClearToken');
    assert.equal(get('savePlaywright').disabled, false);
    assert.equal(get('testPlaywright').disabled, true);
    await emit('playwrightClearToken');
    assert.equal(get('savePlaywright').disabled, true);
    assert.equal(get('testPlaywright').disabled, false);
    await emit('playwrightSettingsForm', 'submit');
    assert.equal(requests.some(r => r.method === 'PATCH'), false);
    await emit('closeSettings');
    assert.ok(get('collectionDialog').open);
});

test('manual testing keeps the Chrome confirmation prompt visible until pairing finishes', async () => {
    const pending = Promise.withResolvers();
    const { emit, get } = await dashboard(url => {
        if (url === endpoint) return idle;
        if (url === settings + '/test') return pending.promise;
        return { profile: 'Default', hasToken: false };
    });
    await emit('openSettings');
    await emit('playwrightCategory');
    await emit('testPlaywright');
    assert.match(get('playwrightStatus').textContent, /Chrome.*确认/);
    await emit('feishuCategory');
    await emit('playwrightCategory');
    assert.match(get('playwrightStatus').textContent, /Chrome.*确认/);
    assert.ok(get('testPlaywright').disabled);
    pending.resolve(Response.json({ error: '未确认配对' }, { status: 400 }));
    await flush();
    assert.equal(get('playwrightStatus').textContent, '未确认配对');
    assert.equal(get('testPlaywright').disabled, false);
});

test('unavailable APIs prevent starting a job', async () => {
    const { get, emit } = await dashboard(() => Response.json({ error: '服务未启用' }, { status: 404 }));
    await emit('openProductCollection');
    assert.ok(get('collectionStart').disabled);
    assert.equal(get('collectionStatus').dataset.state, 'error');
    await emit('openSettings');
    await emit('playwrightCategory');
    assert.ok(get('testPlaywright').disabled);
    assert.equal(get('playwrightStatus').dataset.state, 'error');
});

test('桌面版的乘方商品、业绩汇总能打开采集窗口，系统设置可读取连接配置', async () => {
    const { get, emit } = await dashboard(url => url === settings ? { profile: 'Profile 7', hasToken: true } : idle,
        { electron: true });
    for (const [id, live] of [['openProductCollection', false], ['openPerformanceCollection', true]]) {
        assert.equal(get(id).hidden, false);
        await emit(id);
        assert.ok(get('collectionDialog').open);
        assert.equal(get('collectionLiveFields').hidden, !live);
        assert.equal(get('collectionStart').disabled, false);
        await emit('closeCollection');
    }
    await emit('openSettings');
    assert.equal(get('playwrightCategory').hidden, false);
    await emit('playwrightCategory');
    assert.equal(get('playwrightPairing').textContent, '已配置');
    assert.equal(get('savePlaywright').disabled, true);
    assert.equal(get('testPlaywright').disabled, false);
});

test('the performance workspace reloads after overlapping archive changes without replacing a manual file', async () => {
    const pending = Promise.withResolvers();
    let revision = 0;
    const job = { type: 'performance', startDate: '2026-12-01', endDate: '2026-12-14', date: '2026-12-01' };
    const snapshots = shops.map(shop => ({
        shop, date: job.date, collectedAt: '2026-12-15T00:00:00Z',
        data: { startDate: job.startDate, endDate: job.endDate, rows: [] }
    }));
    const { get, tick } = await dashboard(url => {
        if (url === endpoint) return { ...idle, id: 'started', job, revision, state: revision < 2 ? 'running' : 'completed' };
        if (url === '/api/qianchuan/live-performance') return revision === 1 ? pending.promise : { snapshots };
        throw new Error('Unexpected URL');
    }, { performance: true });
    const [manual, auto] = get('wp-detail-files').children;
    const input = manual.children.find(child => child.type === 'file');
    input.files = [new File(['sample'], 'manual.csv')];
    input.emit('change');
    revision = 1;
    await tick();
    revision = 2;
    await tick();
    pending.resolve({ snapshots: [] });
    await flush();
    assert.equal(manual.querySelector('[data-wp-file-name]').textContent, 'manual.csv');
    assert.match(auto.querySelector('[data-wp-file-name]').textContent, /2026-12-01_2026-12-14\.csv$/);
    assert.equal(get('wp-vault-count').textContent, '3 / 3');
});

test('exports original product JSON and store-specific hourly CSV using archived data', async () => {
    const { emit, change, requests, downloads } = await dashboard(url => {
        if (url === endpoint) return idle;
        if (url.startsWith('/api/qianchuan/snapshots?')) return { snapshots: [
            { shop: shops[0], kind: 'products', data: { products: [1] } },
            { shop: shops[0], kind: 'materials', data: { items: [2] } }
        ] };
        return { snapshots: [{ shop: shops[1], date: '2027-01-01', collectedAt: '2027-01-01T00:00:00Z', data: {
            startDate: '2027-01-01', endDate: '2027-01-01',
            rows: [{ date: '2027-01-01', time: '00:00:00', cost: 0, gmv: 9.5, refundRate1h: 0.021 }]
        } }] };
    });
    await emit('openProductCollection');
    await emit('exportCollectionJson');
    assert.equal(requests.at(-1).url, '/api/qianchuan/snapshots?date=2027-01-01');
    assert.equal(downloads[0].name, 'w-小助手-千川商品统计-2027-01-01.json');
    assert.deepEqual(JSON.parse(await downloads[0].file.text())[0], {
        shop: shops[0], materials: { items: [2] }, ranking: { products: [1] }, associations: null
    });
    await emit('collectionPerformance');
    await change('collectionExportShop', shops[1]);
    await emit('exportCollectionCsv');
    const query = new URL(requests.at(-1).url, 'http://localhost');
    assert.equal(query.pathname, '/api/qianchuan/live-performance');
    assert.deepEqual(Object.fromEntries(query.searchParams), { shop: shops[1], startDate: '2027-01-01', endDate: '2027-01-01' });
    assert.equal(downloads[1].name, shops[1] + '_2027-01-01_至_2027-01-01.csv');
    assert.equal(await downloads[1].file.text(), '日期,时段,消耗,GMV,1小时内退款率\r\n2027-01-01,00:00:00,0,9.5,2.1%');
});
