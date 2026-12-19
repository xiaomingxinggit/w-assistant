const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { SpeechModel } = require('../src/collector/transcription/model');
const { Recognizer } = require('../src/collector/transcription/recognizer');

const file = { name: 'tokens.txt', size: 6, sha256: createHash('sha256').update('中文').digest('hex') };

function fixture(t, fetchImpl) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '语音模型-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return new SpeechModel(dir, { files: [file], fetchImpl });
}

test('模型校验能识别等长损坏，安装只替换核验过的文件，重启后可完全离线使用', async t => {
    const model = fixture(t, async () => new Response('中文'));
    const tokens = path.join(model.directory, file.name);
    fs.writeFileSync(tokens, '繁體');
    await assert.rejects(model.verify(), /模型/);
    assert.equal(model.view().state, 'error');
    await Promise.all([model.install(), model.install()]);
    assert.equal(model.view().state, 'ready');
    assert.equal(fs.readFileSync(tokens, 'utf8'), '中文');
    const reopened = new SpeechModel(model.directory, { files: [file], fetchImpl: null });
    await reopened.verify();
    assert.equal(reopened.view().state, 'ready');
    assert.deepEqual(fs.readdirSync(model.directory), ['tokens.txt']);
});

test('下载截断、过长、等长伪造都不能启用或留下临时文件', async t => {
    for (const body of ['中', '中文汉', '错字']) {
        const model = fixture(t, async () => new Response(body));
        assert.equal(model.view().state, 'missing');
        await assert.rejects(model.install(), /模型/);
        assert.equal(model.view().state, 'error');
        assert.deepEqual(fs.readdirSync(model.directory), []);
    }
});

test('停止下载释放请求，保留已核验的文件', async t => {
    const { promise, resolve } = Promise.withResolvers();
    const model = fixture(t, (_, { signal }) => new Promise((_, reject) => {
        resolve();
        signal.addEventListener('abort', () => reject(signal.reason));
    }));
    const task = model.install();
    await promise;
    model.cancel();
    await assert.rejects(task);
    assert.equal(model.view().state, 'missing');
    assert.deepEqual(fs.readdirSync(model.directory), []);
});

test('识别进程首次启动及退出重建时必须重新核验模型', async t => {
    const model = fixture(t, async () => new Response('中文'));
    await model.install();
    const engine = new Recognizer(model);
    let launched = 0;
    engine.launch = () => {
        launched++;
        engine.child = { kill() {}, send: (_, done) => done(new Error('退出')) };
    };
    const replace = () => fs.writeFileSync(path.join(model.directory, file.name), '替换');
    replace();
    await assert.rejects(engine.push('test', {}), /模型/);
    assert.equal(launched, 0);
    assert.equal(model.view().state, 'error');
    await model.install();
    await assert.rejects(engine.push('test', {}), /进程已断开/);
    replace();
    await assert.rejects(engine.push('test', {}), /模型/);
    assert.equal(launched, 1);
});
