const fs = require('fs');
const path = require('path');
const { createHash, randomUUID } = require('crypto');

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const archiveNamePattern = /^[a-f0-9]{64}\.jsonl$/;

function snapshotKey(shop, kind) {
    return createHash('sha256').update(JSON.stringify([shop, kind])).digest('hex');
}

function associationKey({ id, startDate, endDate }) {
    return JSON.stringify([id, startDate, endDate]);
}

function readHeader(file) {
    const descriptor = fs.openSync(file, 'r');
    try {
        const bytes = Buffer.alloc(1024);
        const length = fs.readSync(descriptor, bytes, 0, bytes.length, 0);
        const end = bytes.subarray(0, length).indexOf(10);
        return end === -1 ? null : JSON.parse(bytes.subarray(0, end).toString('utf8'));
    } finally {
        fs.closeSync(descriptor);
    }
}

function readData(file) {
    const content = fs.readFileSync(file, 'utf8');
    return JSON.parse(content.slice(content.indexOf('\n') + 1));
}

function listDirectory(directory) {
    try {
        return fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
}

class QianchuanSnapshots {
    constructor(dataDir) {
        this.dataDir = path.join(dataDir, 'qianchuan_snapshots');
    }

    save({ shop, date, kind, collectedAt, data }) {
        const directory = path.join(this.dataDir, date);
        const file = path.join(directory, `${snapshotKey(shop, kind)}.jsonl`);
        const metadata = { shop, date, kind, collectedAt };
        const stored = fs.existsSync(file) ? readHeader(file) : null;
        let payload = { data };
        if (kind === 'associations') {
            const previous = stored && readData(file);
            const items = new Map((previous?.data.items || []).map(item => [associationKey(item), item]));
            const collectedTimes = new Map(previous?.collectedTimes || []);
            let changed = false;
            for (const item of data.items) {
                const key = associationKey(item);
                const previousItem = items.get(key);
                const complete = item.complete === true;
                const wasComplete = previousItem?.complete === true;
                const timestamp = item.collectedAt || collectedAt;
                if (wasComplete && !complete) continue;
                if (complete === wasComplete && collectedTimes.get(key) > timestamp) continue;
                collectedTimes.set(key, timestamp);
                items.set(key, item);
                changed = true;
            }
            if (stored && !changed) return false;
            if (collectedTimes.size) {
                metadata.collectedAt = [...collectedTimes.values()].reduce((last, time) => last > time ? last : time);
            }
            payload = { data: { ...data, items: [...items.values()] }, collectedTimes: [...collectedTimes] };
        } else if (stored?.collectedAt > collectedAt) {
            return false;
        }

        fs.mkdirSync(directory, { recursive: true });
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
            // Read the small first line for the index without loading archived metrics.
            fs.writeFileSync(temporary, `${JSON.stringify(metadata)}\n${JSON.stringify(payload)}\n`, 'utf8');
            fs.renameSync(temporary, file);
            return true;
        } finally {
            fs.rmSync(temporary, { force: true });
        }
    }

    list({ date, shop }) {
        const dates = date ? [date] : listDirectory(this.dataDir)
            .filter(entry => entry.isDirectory() && datePattern.test(entry.name))
            .map(entry => entry.name);
        const snapshots = [];
        for (const day of dates) {
            const directory = path.join(this.dataDir, day);
            for (const entry of listDirectory(directory)) {
                if (!entry.isFile() || !archiveNamePattern.test(entry.name)) continue;
                const file = path.join(directory, entry.name);
                const metadata = readHeader(file);
                if (!metadata || (shop && metadata.shop !== shop)) continue;
                snapshots.push(date ? { ...metadata, data: readData(file).data } : metadata);
            }
        }
        return snapshots.sort((a, b) => b.date.localeCompare(a.date) || a.shop.localeCompare(b.shop) || a.kind.localeCompare(b.kind));
    }
}

module.exports = { QianchuanSnapshots };
