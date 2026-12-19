const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { Recognizer } = require('../src/collector/transcription/recognizer');
const { SpeechModel } = require('../src/collector/transcription/model');

const samples = process.env.WA_ASR_SAMPLES;

test('本机 Paraformer 多路同时出草稿，先停的尾句完整且独立，静音不写稿', {
    skip: !samples, timeout: 35000
}, async t => {
    const model = new SpeechModel(process.env.WA_ASR_MODEL);
    const recognizer = new Recognizer(model);
    t.after(() => recognizer.close());
    const run = async (id, audio) => {
        const results = [];
        const startMs = 1700000000000;
        for (let pos = 0; pos < audio.length; pos += 4800) {
            results.push(...await recognizer.push(id, {
                samples: audio.slice(pos, pos + 4800), sampleRate: 16000, atMs: startMs + pos / 16
            }));
        }
        const final = await recognizer.finish(id);
        assert.deepEqual(await recognizer.finish(id), []);
        results.push(...final);
        for (const item of results) {
            assert.ok(item.startMs >= startMs && item.endMs <= startMs + Math.ceil(audio.length / 16));
            assert.ok(item.endMs > item.startMs);
            assert.doesNotMatch(item.text, /\u00b7/);
        }
        return {
            partial: results.some(r => !r.final && r.text),
            text: results.filter(r => r.final).map(r => r.text).join('')
        };
    };
    const wav = n => {
        const bytes = fs.readFileSync(path.join(samples, n + '.wav'));
        assert.equal(bytes.readUInt32LE(24), 16000);
        return new Int16Array(bytes.buffer, bytes.byteOffset + 44, (bytes.length - 44) / 2);
    };
    const [short, long, silent] = await Promise.all([
        run('first', wav(1)), run('second', wav(0)), run('silent', new Int16Array(96000))
    ]);
    t.diagnostic(JSON.stringify({ short, long, silent }));
    assert.equal(short.partial && long.partial, true);
    assert.match(short.text, /第二种.*意思/);
    assert.match(long.text, /昨天.*星期三/);
    assert.doesNotMatch(short.text, /昨天|星期三/);
    assert.doesNotMatch(long.text, /第二种|意思/);
    assert.equal(silent.text, '');
});
