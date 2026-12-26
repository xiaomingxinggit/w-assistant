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
        const { registerFeishuApp } = load('../feishu-registration');
        let ready = false;
        const credentials = await registerFeishuApp({
            fetchImpl: async (_url, options) => Response.json(options.body.get('action') === 'begin'
                ? { verification_uri_complete: 'https://accounts.feishu.cn/confirm?user_code=sample', device_code: 'sample' }
                : { client_id: api.appId, client_secret: api.appSecret, user_info: { open_id: api.ownerId } }),
            onQRCodeReady: ({ qrCode }) => { ready = qrCode.startsWith('data:image/svg+xml;base64,'); }
        });
        assert.ok(ready);
        assert.equal(credentials.openId, api.ownerId);
        const sync = new FeishuSync({ settings, browser: new BrowserOperations(settings.directory), fetchImpl: api.fetchImpl });
        assert.equal(await sync.destination(), null);
        assert.equal((await settings.read()).hasAppSecret, false);
        await settings.patch({ appId: api.appId, appSecret: api.appSecret });
        const { ticket } = await sync.setup.run({});
        assert.equal(api.created, 0);
        await sync.setup.run({ ticket });
        const initial = await sync.destination();
        assert.equal(initial.tableId, api.tableId);
        assert.equal(initial.folderUrl, api.drive.workspace.folderUrl);
        assert.equal(api.owners.get(api.appToken), api.ownerId);
        process.env.APPDATA = path.join(profile, '重装');
        const second = new FeishuSettings();
        const next = new FeishuSync({ settings: second, browser: new BrowserOperations(second.directory), fetchImpl: api.fetchImpl });
        assert.equal(await next.destination(), null);
        await second.patch({ appId: api.appId, appSecret: api.appSecret });
        const offer = await next.setup.run({});
        assert.equal(offer.restore, true);
        await next.setup.run({ ticket: offer.ticket });
        assert.deepEqual(await next.destination(), initial);
        assert.equal(api.created, 1);
        assert.equal(api.drive.writes.filter(item => item === 'folder').length, 1);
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

if (process.versions.electron && process.argv.includes('--updated')) {
    const archive = path.join(process.resourcesPath, 'app.asar');
    const { detectInstallation, acknowledgeUpdate } = require(path.join(archive, 'src/presentation/update-install'));
    assert.equal(detectInstallation(), 'portable');
    assert.equal(path.basename(process.env.PORTABLE_EXECUTABLE_FILE), '重命名 免安装.exe');
    acknowledgeUpdate(process.env.W_ASSISTANT_UPDATE_ACK).then(sent => {
        assert.ok(sent);
    }).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
} else if (process.versions.electron) {
    const archive = path.join(process.resourcesPath, 'app.asar');
    const load = createRequire(path.join(archive, 'src/collector/qianchuan-browser/connection.js'));
    assert.ok(fs.statSync(path.join(process.resourcesPath, 'native/UpdateInstall.exe')).size > 0);
    assert.equal(load('../../presentation/update-install').detectInstallation(), undefined);
    assert.equal(typeof load('../../presentation/portable-update').UpdateManager, 'function');
    for (const asset of ['logo.jpg', 'app.ico', 'software-update.js', 'software-update.css', 'feishu-connect.js',
        'feishu-connect.css', 'shop-browser.js', 'shop-browser.css']) {
        assert.ok(fs.statSync(path.join(archive, 'src/presentation/renderer', asset)).size > 0);
    }
    for (const name of ['browser-bridge', 'browser/index', 'browser/transport', 'browser/navigation', 'browser/overlays',
        'browser/preload', 'browser/task-pointer']) {
        assert.ok(load.resolve('../../presentation/' + name).startsWith(archive + path.sep));
    }
    const driver = load.resolve('playwright-core');
    assert.ok(load.resolve('qrcode-generator').startsWith(archive + path.sep));
    assert.ok(fs.statSync(path.join(process.resourcesPath, 'native/ReadRoster.exe')).size > 0);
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
    test('真实免安装包改名后仍能识别包装器和更新参数，在原文件旁写入回执', {
        skip: process.platform !== 'win32'
    }, t => {
        const { assetName } = require('../src/presentation/github-release');
        const { version } = require('../package.json');
        const token = require('node:crypto').randomBytes(16).toString('hex');
        const parent = fs.realpathSync(require('node:os').tmpdir());
        const root = fs.mkdtempSync(path.join(parent, 'wa-wrapper-'));
        t.after(() => {
            assert.equal(path.dirname(root), parent);
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
        });
        const wrapper = path.join(root, '重命名 免安装.exe');
        fs.copyFileSync(path.resolve(__dirname, '../dist', assetName('portable', version)), wrapper);
        const result = spawnSync(wrapper, [__filename, '--updated'], {
            cwd: root, windowsHide: true, timeout: 60000, encoding: 'utf8',
            env: {
                ...process.env, ELECTRON_RUN_AS_NODE: '1', W_ASSISTANT_UPDATE_ACK: token,
                APPDATA: root, LOCALAPPDATA: root, TEMP: root, TMP: root
            }
        });
        assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
        assert.equal(fs.readFileSync(path.join(root, '.w-assistant-' + token + '.ready'), 'utf8'), 'ready');
    });

    test('安装包、免安装包和主程序的图标及产品版本一致，旧客户端的校验清单对应免安装包', {
        skip: process.platform !== 'win32'
    }, async () => {
        const { createHash } = require('node:crypto');
        const { Data, NtExecutable, NtExecutableResource, Resource } = require('resedit');
        const { assetName } = require('../src/presentation/github-release');
        const { version } = require('../package.json');
        const dist = path.resolve(__dirname, '../dist');
        const icon = Data.IconFile.from(fs.readFileSync(path.resolve(__dirname, '../src/presentation/renderer/app.ico')));
        const symbol = icon.icons.find(entry => entry.data.width === 256 || entry.width === 256);
        assert.ok(symbol, '缺少 256 像素图标');
        const original = Buffer.from(symbol.data.isRaw() ? symbol.data.bin : symbol.data.generate());
        const portable = assetName('portable', version);
        for (const file of [portable, assetName('installer', version), 'win-unpacked/w-小助手.exe']) {
            const bytes = fs.readFileSync(path.join(dist, file));
            assert.ok(bytes.length < 512 * 1024 * 1024, file);
            const { entries } = NtExecutableResource.from(NtExecutable.from(bytes));
            assert.ok(entries.some(e => e.type === 3 && original.equals(Buffer.from(e.bin))), file + ' 未嵌入应用图标');
            const [info] = Resource.VersionInfo.fromEntries(entries);
            const strings = info.getStringValues(info.getAllLanguagesForStringValues()[0]);
            assert.equal(strings.ProductName, 'w-小助手');
            assert.equal(strings.ProductVersion.split('.').slice(0, 3).join('.'), version);
        }
        const hash = createHash('sha256');
        const source = fs.createReadStream(path.join(dist, portable));
        for await (const chunk of source) hash.update(chunk);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dist, 'portable-update.json'), 'utf8')),
            { version, size: source.bytesRead, sha256: hash.digest('hex') });
    });
    test('Windows 包内置 Playwright、钉钉排班，飞书可初始化和重装恢复，榜单重启后可读取', { skip: process.platform !== 'win32' }, () => {
        const exe = path.resolve(__dirname, '../dist/win-unpacked/w-小助手.exe');
        assert.ok(fs.existsSync(exe), '请先在 backend 目录执行 npm run build:win');
        const result = spawnSync(exe, [__filename], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 40000, encoding: 'utf8'
        });
        assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    });
}
