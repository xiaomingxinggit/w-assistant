const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pipeline } = require('node:stream/promises');
const { createHash, randomUUID } = require('node:crypto');

const model = 'sherpa-onnx-streaming-paraformer-bilingual-zh-en';
const revision = '8e40c43232a1c5c66c82111efc5820d3accca11b';
const base = 'https://huggingface.co/csukuangfj/' + model + '/resolve/' + revision + '/';
const directory = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.cache'), 'w-assistant', 'models', model);
const manifest = [
    { name: 'tokens.txt', size: 75756, sha256: '59aba8873a2ed1e122c25fee421e25f283b63290efbde85c1f01a853d83cb6e6' },
    { name: 'encoder.int8.onnx', size: 165462184, sha256: '81a70226a8934e6ed92aa1d4fc486b428b5398e2f2619ed4897b7294cab90e9a' },
    { name: 'decoder.int8.onnx', size: 71664561, sha256: 'f3cca9f77bb9d93c8fcbfb63ae617b6b1ee96818df3aa3b151c40658fe38594f' }
];

async function verified(file, spec, signal) {
    const status = await fs.promises.lstat(file).catch(() => null);
    if (!status?.isFile() || status.size !== spec.size) return false;
    const hash = createHash('sha256');
    await pipeline(fs.createReadStream(file), hash, { signal });
    return hash.digest('hex') === spec.sha256;
}

class SpeechModel {
    constructor(folder = directory, { files = manifest, fetchImpl = fetch } = {}) {
        this.directory = folder;
        this.files = files;
        this.fetch = fetchImpl;
        this.total = files.reduce((n, item) => n + item.size, 0);
        this.state = files.every(item => fs.existsSync(path.join(folder, item.name))) ? 'ready' : 'missing';
    }

    view() {
        return { state: this.state, progress: Math.floor((this.bytes || 0) * 100 / this.total),
            sizeMiB: Math.ceil(this.total / 1048576) };
    }

    cancel() { this.controller?.abort(); }
    install() { return this.prepare(true); }
    verify() { return this.prepare(false); }

    prepare(download) {
        if (this.pending) return this.pending;
        this.controller = new AbortController();
        const { signal } = this.controller;
        this.state = download ? 'downloading' : 'checking';
        this.bytes = 0;
        this.pending = this.checkFiles(download, signal).then(() => {
            this.state = 'ready';
        }).catch(() => {
            this.state = signal.aborted ? 'missing' : 'error';
            throw new Error(download ? '模型下载失败，请检查网络和磁盘空间' : '请重新下载语音模型');
        }).finally(() => {
            this.pending = this.controller = null;
        });
        return this.pending;
    }

    async checkFiles(download, signal) {
        if (download) await fs.promises.mkdir(this.directory, { recursive: true });
        for (const item of this.files) {
            signal.throwIfAborted();
            const file = path.join(this.directory, item.name);
            if (await verified(file, item, signal)) this.bytes += item.size;
            else if (download) await this.download(file, item, signal);
            else throw new Error();
        }
    }

    async download(file, item, cancel) {
        const temp = file + '.' + randomUUID() + '.tmp';
        const signal = AbortSignal.any([cancel, AbortSignal.timeout(600000)]);
        const response = await this.fetch(base + item.name, { signal });
        if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw new Error();
        }
        let size = 0;
        const hash = createHash('sha256');
        try {
            const output = await fs.promises.open(temp, 'wx');
            try {
                for await (const chunk of response.body) {
                    signal.throwIfAborted();
                    size += chunk.length;
                    if (size > item.size) throw new Error();
                    hash.update(chunk);
                    await output.writeFile(chunk);
                    this.bytes += chunk.length;
                }
            } finally {
                await output.close();
            }
            if (size !== item.size || hash.digest('hex') !== item.sha256) throw new Error();
            signal.throwIfAborted();
            await fs.promises.rename(temp, file);
        } finally {
            await fs.promises.rm(temp, { force: true });
        }
    }
}

module.exports = { SpeechModel };
