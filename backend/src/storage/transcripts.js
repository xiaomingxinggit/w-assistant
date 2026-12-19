const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const filename = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.jsonl$/;
const clean = value => value.replace(/[\x00-\x1f\x7f\u00b7]+/g, ' ').trim();
const shopLabel = value => clean(value || '').slice(0, 160);

function header(line, id) {
    const meta = JSON.parse(line);
    if (meta.id !== id || !/^[1-9]\d{0,29}$/.test(meta.roomId) || !Number.isSafeInteger(meta.startedAtMs)) {
        throw new Error('无效的转录记录');
    }
    return { id, roomId: meta.roomId, shop: clean(meta.shop), startedAtMs: meta.startedAtMs };
}

class Transcripts {
    constructor(dataDir) {
        this.directory = path.join(dataDir, 'transcripts');
    }

    create(roomId, shop) {
        return { id: randomUUID(), roomId, shop: shopLabel(shop), startedAtMs: Date.now() };
    }

    async append(meta, line, first, observedShop) {
        const file = path.join(this.directory, meta.id + '.jsonl');
        const record = JSON.stringify(line) + '\n';
        if (first) {
            meta.shop ||= shopLabel(observedShop);
            await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
            await fs.writeFile(file, JSON.stringify(meta) + '\n' + record, { mode: 0o600, flag: 'wx' });
        } else {
            await fs.appendFile(file, record);
        }
    }

    async list() {
        const files = await fs.readdir(this.directory, { withFileTypes: true }).catch(error => {
            if (error.code === 'ENOENT') return [];
            throw error;
        });
        const items = [];
        const buffer = Buffer.alloc(1024);
        for (const entry of files) {
            if (!entry.isFile() || !filename.test(entry.name)) continue;
            const file = await fs.open(path.join(this.directory, entry.name), 'r');
            try {
                const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
                const end = buffer.subarray(0, bytesRead).indexOf(10);
                if (end > 0) items.push(header(buffer.toString('utf8', 0, end), entry.name.slice(0, -6)));
            } catch (error) {
                if (error.code) throw error;
            } finally {
                await file.close();
            }
        }
        return items.sort((a, b) => b.startedAtMs - a.startedAtMs);
    }

    async read(id) {
        if (!filename.test(id + '.jsonl')) return null;
        const file = path.join(this.directory, id + '.jsonl');
        const info = await fs.lstat(file).catch(() => null);
        if (!info?.isFile()) return null;
        const rows = (await fs.readFile(file, 'utf8')).split('\n');
        // 异常退出或恰逢落盘时，最后一个换行符之后的内容还不是完整段落。
        rows.pop();
        const meta = header(rows.shift(), id);
        const lines = rows.map(row => {
            const { startMs, endMs, text } = JSON.parse(row);
            return { startMs, endMs, text: clean(text) };
        });
        return { ...meta, lines };
    }
}

module.exports = { Transcripts };
