const { fork } = require('node:child_process');
const path = require('node:path');

class Recognizer {
    constructor(model) {
        this.model = model;
        this.pending = new Map();
        this.sequence = 0;
    }

    launch() {
        // 原生推理放在单独进程，避免阻塞指标采集或因驱动异常退出总控。
        const child = fork(path.join(__dirname, 'worker.js'), [this.model.directory], {
            windowsHide: true, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc']
        });
        this.child = child;
        child.on('message', ({ key, results }) => {
            const entry = this.pending.get(key);
            if (!entry || child !== this.child) return;
            this.pending.delete(key);
            clearTimeout(entry.timeout);
            if (Array.isArray(results)) entry.resolve(results);
            else entry.reject(new Error('语音识别失败'));
        });
        const failed = () => {
            if (child === this.child) this.close();
        };
        child.once('error', failed);
        child.once('exit', failed);
        child.once('disconnect', failed);
    }

    request(id, frame) {
        const key = ++this.sequence;
        const child = this.child;
        return new Promise((resolve, reject) => {
            const fail = () => { if (this.child === child) this.close(); };
            const timeout = setTimeout(fail, 20000);
            this.pending.set(key, { resolve, reject, timeout });
            child.send({ key, id, frame }, error => { if (error) fail(); });
        });
    }

    async push(id, frame) {
        if (!this.child) {
            await this.model.verify();
            if (!this.child) this.launch();
        }
        return this.request(id, frame);
    }
    finish(id) { return this.child ? this.request(id) : Promise.resolve([]); }

    close() {
        const child = this.child;
        this.child = null;
        child?.kill();
        for (const { timeout, reject } of this.pending.values()) {
            clearTimeout(timeout);
            reject(new Error('语音识别进程已断开'));
        }
        this.pending.clear();
    }
}

module.exports = { Recognizer };
