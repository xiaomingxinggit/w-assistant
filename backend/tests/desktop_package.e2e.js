const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

async function checkNewProfile(load) {
    const { setupApi } = require('./feishu-setup-fixture');
    const { FeishuSettings } = load('../../storage/settings');
    const { FeishuSync } = load('../feishu-sync');
    const { BrowserOperations } = load('../browser-operations');
    const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'desktop-feishu-'));
    const old = process.env.APPDATA;
    try {
        process.env.APPDATA = path.join(profile, '新用户');
        const settings = new FeishuSettings();
        assert.equal(settings.directory, path.join(profile, '新用户', 'w-assistant', 'settings'));
        const api = setupApi();
        const sync = new FeishuSync({ settings, browser: new BrowserOperations(settings.directory), fetchImpl: api.fetchImpl });
        assert.equal(await sync.destination(), null);
        assert.equal((await settings.read()).hasAppSecret, false);
        await settings.patch({ appId: api.appId, appSecret: api.appSecret });
        const { ticket } = await sync.setup.run({});
        assert.equal(api.created, 0);
        await sync.setup.run({ ticket });
        assert.equal((await sync.destination()).tableId, api.tableId);
        assert.equal(api.owners.get(api.appToken), api.ownerId);
    } finally {
        if (old === undefined) delete process.env.APPDATA;
        else process.env.APPDATA = old;
        fs.rmSync(profile, { recursive: true, force: true });
    }
}

async function checkSpeech(load) {
    assert.equal(load('opencc-js/t2cn').Converter({ from: 't', to: 'cn' })('歡迎來到直播間'), '欢迎来到直播间');
    assert.equal(typeof load('sherpa-onnx-node').OnlineRecognizer, 'function');
    if (!process.env.WA_ASR_SAMPLES) return;
    const { SpeechModel } = load('../transcription/model');
    const { Recognizer } = load('../transcription/recognizer');
    const model = new SpeechModel(process.env.WA_ASR_MODEL);
    const asr = new Recognizer(model);
    try {
        const bytes = fs.readFileSync(path.join(process.env.WA_ASR_SAMPLES, '1.wav'));
        const audio = new Int16Array(bytes.buffer, bytes.byteOffset + 44, (bytes.length - 44) / 2);
        const results = [];
        for (let i = 0; i < audio.length; i += 4800) {
            results.push(...await asr.push('room', {
                samples: audio.slice(i, i + 4800), sampleRate: 16000, atMs: 1700000000000 + i / 16
            }));
        }
        results.push(...await asr.finish('room'));
        assert.match(results.filter(r => r.final).map(r => r.text).join(''), /第二种.*意思/);
    } finally {
        asr.close();
    }
}

if (process.versions.electron) {
    const archive = path.join(process.resourcesPath, 'app.asar');
    const load = createRequire(path.join(archive, 'src/collector/qianchuan-browser/connection.js'));
    const driver = load.resolve('playwright-core');
    assert.ok(driver.startsWith(archive + path.sep), 'Playwright 必须从桌面包内加载');
    assert.equal(typeof load('playwright-core').chromium.connectOverCDP, 'function');
    const { rosterSheets } = load('../../presentation/renderer/performance/calculation');
    const XLSX = load('xlsx-js-style/dist/xlsx.bundle.js');
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        ['', '2026-12-01'], ['直播号', 'chikoku官方旗舰店'], ['', '主播'], ['', '小林 12:00-13:00']
    ]), '排班');
    assert.deepEqual(rosterSheets(book), { latest: '2026-12', sheets: ['排班'] });
    const data = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
    assert.equal(load('../feishu-roster').rosterRecords(data)[0].单元格, 'B4');
    Promise.all([checkNewProfile(load), checkSpeech(load)]).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
    assert.equal(typeof load('../live-archive/tasks').LiveArchive, 'function');
    assert.ok(fs.existsSync(path.join(archive, 'src/presentation/renderer/feishu-live.js')));
    assert.ok(fs.existsSync(path.join(archive, 'src/presentation/renderer/feishu-live.css')));
    assert.equal(typeof load('../feishu-sheet').syncSheet, 'function');
    assert.equal(typeof load('exceljs/dist/exceljs.min.js').Workbook, 'function');
    assert.ok(fs.existsSync(path.join(archive, 'src/presentation/renderer/feishu-grid.js')));
    const { downloadRoster } = load('../dingtalk-download');
    assert.rejects(downloadRoster('invalid.xlsx', { signal: new AbortController().signal, progress() {} }),
        /下载文件名无效/).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
    const { IndustryReports } = load('../../storage/industry');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'desktop-ranking-'));
    try {
        const store = new IndustryReports(dir);
        const report = {
            kind: 'merchant', period: '近1天', carrier: '不限',
            columns: ['店铺名称', '店铺ID'], rows: [{ label: '1', values: ['鞋店', '10001'] }]
        };
        const id = store.save(report);
        store.close();
        const reopened = new IndustryReports(dir);
        try {
            assert.equal(reopened.list()[0].id, id);
            assert.deepEqual(reopened.read(id), { id, ...report });
        } finally {
            reopened.close();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
} else {
    const test = require('node:test');
    const { spawnSync } = require('node:child_process');
    test('Windows 包内置 Playwright、钉钉排班，新用户可初始化飞书，榜单重启后可读取', { skip: process.platform !== 'win32' }, () => {
        const exe = path.resolve(__dirname, '../dist/win-unpacked/w-小助手.exe');
        assert.ok(fs.existsSync(exe), '请先在 backend 目录执行 npm run build:win');
        const result = spawnSync(exe, [__filename], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 40000, encoding: 'utf8'
        });
        assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    });
}
