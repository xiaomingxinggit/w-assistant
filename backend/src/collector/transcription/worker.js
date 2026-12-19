const path = require('node:path');
const { OnlineRecognizer } = require('sherpa-onnx-node');
const convert = require('opencc-js/t2cn').Converter({ from: 't', to: 'cn' });

const file = name => path.join(process.argv[2], name);
const recognizer = new OnlineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
        paraformer: { encoder: file('encoder.int8.onnx'), decoder: file('decoder.int8.onnx') },
        tokens: file('tokens.txt'), numThreads: 2, provider: 'cpu'
    },
    // 短于两个解码块的停顿可能仍是句中换气，过早 reset 会丢掉上下文和尾字。
    enableEndpoint: true, rule1MinTrailingSilence: 2.4, rule2MinTrailingSilence: 1.3, rule3MinUtteranceLength: 20
});
const streams = new Map();

function decode(state, results, finish) {
    const { stream, sampleRate, endMs } = state;
    if (finish) {
        // Paraformer 依赖后续声音补齐最后一个块。补的静音不延长文稿时间。
        stream.acceptWaveform({ sampleRate, samples: new Float32Array(sampleRate) });
        stream.inputFinished();
    }
    let updated = finish;
    while (recognizer.isReady(stream)) {
        recognizer.decode(stream);
        updated = true;
    }
    if (!updated) return;
    const final = finish || recognizer.isEndpoint(stream);
    const text = convert(recognizer.getResult(stream).text).replace(/[\s\u00b7]+/g, ' ').trim();
    if (text) results.push({ startMs: state.startMs, endMs, text, final });
    if (final && !finish) {
        recognizer.reset(stream);
        state.startMs = endMs;
    }
}

function recognize(id, frame) {
    const results = [];
    let state = streams.get(id);
    if (state && (!frame || frame.sampleRate !== state.sampleRate || frame.atMs > state.endMs + 1500)) {
        streams.delete(id);
        decode(state, results, true);
        state = null;
    }
    if (!frame) return results;
    const { atMs, sampleRate, samples } = frame;
    if (!state) {
        state = { stream: recognizer.createStream(), sampleRate, startMs: atMs };
        streams.set(id, state);
    }
    state.endMs = atMs + Math.round(samples.length * 1000 / sampleRate);
    state.stream.acceptWaveform({ sampleRate, samples: Float32Array.from(samples, value => value / 32768) });
    decode(state, results, false);
    return results;
}

process.on('message', ({ key, id, frame }) => {
    try {
        process.send({ key, results: recognize(id, frame) });
    } catch {
        streams.delete(id);
        process.send({ key, results: null });
    }
});
process.on('disconnect', () => process.exit(0));
