const { setTimeout: delay } = require('node:timers/promises');
const { openAudio } = require('../live-preview');
const { LiveMonitorError, browsers, roomPattern } = require('../live-settings');
const { Transcripts } = require('../../storage/transcripts');
const { SpeechModel } = require('./model');
const { Recognizer } = require('./recognizer');

class SourceError extends Error {}

async function capture(operation, timeoutMs, signal) {
    let timer, cancel;
    try {
        signal?.throwIfAborted();
        const deadline = new Promise((_, reject) => {
            cancel = () => reject(new Error());
            timer = setTimeout(cancel, timeoutMs);
            signal?.addEventListener('abort', cancel, { once: true });
        });
        return await Promise.race([operation(), deadline]);
    } catch (error) {
        throw new SourceError(error instanceof LiveMonitorError ? error.message : '直播音轨已断开');
    } finally {
        clearTimeout(timer);
        if (cancel) signal?.removeEventListener('abort', cancel);
    }
}

class TranscriptionSessions {
    constructor(monitor, dataDir, drivers = {}, onUpdate = () => {}) {
        this.monitor = monitor;
        this.onUpdate = onUpdate;
        this.store = new Transcripts(dataDir);
        this.model = drivers.model || new SpeechModel();
        this.recognizer = drivers.recognizer || new Recognizer(this.model);
        this.open = drivers.openAudio || openAudio;
        this.entries = new Map();
    }

    view() {
        const sessions = {};
        for (const [browser, entry] of this.entries) {
            const { meta, state, message, partial, lines } = entry;
            sessions[browser] = { ...meta, active: !!entry.task, state, message, partial, lines };
        }
        return { model: this.model.view(), sessions };
    }

    install() {
        if (this.closing || [...this.entries.values()].some(entry => entry.task)) {
            throw new LiveMonitorError('请先停止转录');
        }
        void this.model.install().catch(() => {});
    }

    start(targets) {
        if (this.closing || !['ready', 'checking'].includes(this.model.view().state)) {
            throw new LiveMonitorError('请先下载语音模型');
        }
        const runs = targets.map(({ browser, roomId }) => {
            const run = this.monitor.runs.get(browser);
            if (!browsers.includes(browser) || typeof roomId !== 'string' || !roomPattern.test(roomId) ||
                run?.state !== 'ready' || run.signal.aborted || run.roomId !== roomId || !this.monitor.matches(browser, run)) {
                throw new LiveMonitorError('直播间已变化，请等待本场接入');
            }
            const entry = this.entries.get(browser);
            if (entry?.task && (entry.run !== run || entry.signal.aborted)) throw new LiveMonitorError('上一场转录正在保存');
            return run;
        });
        for (const run of runs) {
            if (this.entries.get(run.id)?.task) continue;
            const controller = new AbortController();
            const entry = {
                run, controller, signal: AbortSignal.any([run.signal, controller.signal]),
                meta: this.store.create(run.roomId, run.verifiedShop || run.shop || run.observedShop || ''),
                lines: [], partial: null, state: 'connecting', message: ''
            };
            this.entries.set(run.id, entry);
            entry.task = this.collect(entry).then(() => {
                entry.state = 'stopped';
                entry.message = '';
            }).catch(error => {
                entry.state = 'error';
                entry.message = error instanceof LiveMonitorError ? error.message :
                    this.model.view().state === 'error' ? '请重新下载语音模型' : '语音识别失败，请重试';
            }).finally(() => {
                entry.task = entry.run = entry.partial = null;
                if (![...this.entries.values()].some(item => item.task)) this.recognizer.close();
                this.onUpdate();
            });
        }
    }

    async consume(entry, results) {
        for (const { startMs, endMs, text, final } of results) {
            const line = { startMs, endMs, text: text.replace(/[\s\u00b7]+/g, ' ').trim() };
            if (!line.text) continue;
            if (!final) {
                entry.partial = line;
                continue;
            }
            try {
                await this.store.append(entry.meta, line, !entry.lines.length, entry.run.observedShop);
            } catch {
                throw new LiveMonitorError('无法保存文稿，请检查磁盘空间');
            }
            entry.partial = null;
            entry.lines.push(line);
            if (entry.lines.length > 40) entry.lines.shift();
        }
        if (results.length) this.onUpdate();
    }

    async listen(entry) {
        const { run, meta, signal } = entry;
        const opening = new AbortController();
        let input;
        try {
            input = await capture(() => this.open(run, opening.signal), 15000, signal);
        } catch (error) {
            opening.abort();
            throw error;
        }
        // 停止信号可能到达于解码或写盘期间，在播放器端立即截取缓冲并关闭音轨。
        let tail;
        const drain = () => {
            if (!run.signal.aborted) tail = capture(() => input.drain(), 2500, run.signal).catch(() => []);
        };
        if (signal.aborted) drain();
        else signal.addEventListener('abort', drain, { once: true });
        try {
            let received = Date.now();
            let quietMs = 0;
            while (!signal.aborted) {
                await delay(250, undefined, { signal }).catch(() => {});
                if (signal.aborted) break;
                const frame = await capture(() => input.read(), 2500, run.signal);
                if (frame) {
                    received = Date.now();
                    if (!signal.aborted) {
                        quietMs = frame.samples.some(value => Math.abs(value) > 8) ? 0 :
                            quietMs + frame.samples.length * 1000 / frame.sampleRate;
                        entry.state = quietMs >= 2000 ? 'silent' : 'listening';
                        entry.message = '';
                    }
                    await this.consume(entry, await this.recognizer.push(meta.id, frame));
                } else if (Date.now() - received > 6000) throw new SourceError('未收到直播声音');
            }
            if (tail) {
                for (const frame of await tail) await this.consume(entry, await this.recognizer.push(meta.id, frame));
            }
        } finally {
            signal.removeEventListener('abort', drain);
            await capture(() => input.close(), 800).catch(() => {});
            await this.consume(entry, await this.recognizer.finish(meta.id));
        }
    }

    async collect(entry) {
        const { signal } = entry;
        while (!signal.aborted) {
            try {
                await this.listen(entry);
            } catch (error) {
                if (!(error instanceof SourceError)) throw error;
                if (signal.aborted) break;
                entry.state = 'retrying';
                entry.message = error.message;
                await delay(1500, undefined, { signal }).catch(() => {});
            }
        }
    }

    stopRun(run) {
        const entry = this.entries.get(run.id);
        if (entry?.run === run) return this.stop([entry.meta.id]);
    }

    async stop(ids) {
        const tasks = [];
        for (const entry of this.entries.values()) {
            if (!entry.task || (ids && !ids.includes(entry.meta.id))) continue;
            entry.state = 'stopping';
            entry.controller.abort();
            tasks.push(entry.task);
        }
        await Promise.all(tasks);
    }

    async shutdown() {
        this.closing = true;
        if (this.model.view().state === 'downloading') this.model.cancel();
        await Promise.allSettled([this.stop(), this.model.pending]);
    }
}

module.exports = { TranscriptionSessions };
