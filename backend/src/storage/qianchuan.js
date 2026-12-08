const fs = require('fs');
const path = require('path');

let DatabaseSync = null;
try {
    ({ DatabaseSync } = require('node:sqlite'));
} catch {
    DatabaseSync = null;
}

function associationKey({ id, startDate, endDate }) {
    return JSON.stringify([id, startDate, endDate]);
}

function mergePayload(existingRecord, { kind, collectedAt, data }) {
    let nextCollectedAt = collectedAt;
    let payload = { data };

    if (kind === 'associations') {
        const previous = existingRecord ? existingRecord.payload : null;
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
        if (existingRecord && !changed) return null;
        if (collectedTimes.size) {
            nextCollectedAt = [...collectedTimes.values()].reduce((last, time) => last > time ? last : time);
        }
        payload = { data: { ...data, items: [...items.values()] }, collectedTimes: [...collectedTimes] };
    } else if (existingRecord && existingRecord.collectedAt > collectedAt) {
        return null;
    }

    return { nextCollectedAt, payload };
}

class QianchuanSnapshots {
    constructor(dataDir) {
        this.baseDir = dataDir;
        this.dbPath = path.join(dataDir, 'qianchuan_snapshots.db');
        this.fallbackDir = path.join(dataDir, 'qianchuan_snapshots');
        this.db = null;
        this.clearRevision = 0;
    }

    #ensureDb() {
        if (this.db) return this.db;
        fs.mkdirSync(this.baseDir, { recursive: true });
        const db = new DatabaseSync(this.dbPath);
        db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            CREATE TABLE IF NOT EXISTS qianchuan_snapshots (
                shop TEXT NOT NULL,
                date TEXT NOT NULL,
                kind TEXT NOT NULL,
                collected_at TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                PRIMARY KEY (shop, date, kind)
            );
            CREATE INDEX IF NOT EXISTS idx_qianchuan_date_shop
            ON qianchuan_snapshots (date DESC, shop ASC, kind ASC);
        `);
        this.db = db;
        return db;
    }

    #fallbackFile(shop, date, kind) {
        return path.join(
            this.fallbackDir,
            encodeURIComponent(date),
            `${encodeURIComponent(shop)}__${encodeURIComponent(kind)}.json`
        );
    }

    #saveFallback({ shop, date, kind, collectedAt, data }) {
        const filePath = this.#fallbackFile(shop, date, kind);
        let existingRecord = null;
        if (fs.existsSync(filePath)) {
            try {
                existingRecord = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            } catch {
                existingRecord = null;
            }
        }
        const merged = mergePayload(existingRecord, { kind, collectedAt, data });
        if (!merged) return false;
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, JSON.stringify({
            shop, date, kind, collectedAt: merged.nextCollectedAt, payload: merged.payload
        }));
        return true;
    }

    #listFallback({ date, shop } = {}) {
        if (!fs.existsSync(this.fallbackDir)) return [];
        const dates = date
            ? [encodeURIComponent(date)]
            : fs.readdirSync(this.fallbackDir, { withFileTypes: true })
                .filter(d => d.isDirectory())
                .map(d => d.name);
        const rows = [];
        for (const dirName of dates) {
            const dirPath = path.join(this.fallbackDir, dirName);
            if (!fs.existsSync(dirPath)) continue;
            for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
                if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
                try {
                    const parsed = JSON.parse(fs.readFileSync(path.join(dirPath, entry.name), 'utf8'));
                    if (shop && parsed.shop !== shop) continue;
                    const meta = {
                        shop: parsed.shop,
                        date: parsed.date,
                        kind: parsed.kind,
                        collectedAt: parsed.collectedAt
                    };
                    rows.push(date ? { ...meta, data: parsed.payload.data } : meta);
                } catch {
                    // ignore malformed file
                }
            }
        }
        return rows.sort((a, b) =>
            b.date.localeCompare(a.date) || a.shop.localeCompare(b.shop) || a.kind.localeCompare(b.kind)
        );
    }

    #clearFallback() {
        if (!fs.lstatSync(this.fallbackDir, { throwIfNoEntry: false })?.isDirectory()) return 0;
        let deleted = 0;
        for (const date of fs.readdirSync(this.fallbackDir, { withFileTypes: true })) {
            if (!date.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(date.name)) continue;
            const dir = path.join(this.fallbackDir, date.name);
            for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
                if (!file.isFile() || !/__(?:materials|products|associations)\.json$/.test(file.name)) continue;
                fs.unlinkSync(path.join(dir, file.name));
                deleted++;
            }
        }
        return deleted;
    }

    clear() {
        let deleted = this.#clearFallback();
        if (DatabaseSync) {
            if (this.db || fs.lstatSync(this.dbPath, { throwIfNoEntry: false })?.isFile()) {
                deleted += Number(this.#ensureDb().prepare('DELETE FROM qianchuan_snapshots').run().changes);
            }
        } else {
            for (const suffix of ['', '-wal', '-shm', '-journal']) {
                const file = this.dbPath + suffix;
                if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
                fs.unlinkSync(file);
                deleted = null;
            }
        }
        this.clearRevision++;
        return deleted;
    }

    save({ shop, date, kind, collectedAt, data }) {
        if (!DatabaseSync) return this.#saveFallback({ shop, date, kind, collectedAt, data });
        const db = this.#ensureDb();
        const existing = db.prepare(
            'SELECT collected_at, payload_json FROM qianchuan_snapshots WHERE shop = ? AND date = ? AND kind = ?'
        ).get(shop, date, kind);

        const existingRecord = existing
            ? { collectedAt: existing.collected_at, payload: JSON.parse(existing.payload_json) }
            : null;
        const merged = mergePayload(existingRecord, { kind, collectedAt, data });
        if (!merged) return false;

        db.prepare(`
            INSERT INTO qianchuan_snapshots (shop, date, kind, collected_at, payload_json)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (shop, date, kind) DO UPDATE SET
                collected_at = excluded.collected_at,
                payload_json = excluded.payload_json
        `).run(shop, date, kind, merged.nextCollectedAt, JSON.stringify(merged.payload));
        return true;
    }

    list({ date, shop } = {}) {
        if (!DatabaseSync) return this.#listFallback({ date, shop });
        if (!this.db && !fs.existsSync(this.dbPath)) return [];
        const db = this.#ensureDb();
        const conditions = [];
        const params = [];
        if (date) {
            conditions.push('date = ?');
            params.push(date);
        }
        if (shop) {
            conditions.push('shop = ?');
            params.push(shop);
        }
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const columns = date ? 'shop, date, kind, collected_at, payload_json' : 'shop, date, kind, collected_at';
        const rows = db.prepare(
            `SELECT ${columns} FROM qianchuan_snapshots ${where} ORDER BY date DESC, shop ASC, kind ASC`
        ).all(...params);

        return rows.map((row) => {
            const meta = {
                shop: row.shop,
                date: row.date,
                kind: row.kind,
                collectedAt: row.collected_at
            };
            return date ? { ...meta, data: JSON.parse(row.payload_json).data } : meta;
        });
    }

    close() {
        if (!this.db) return;
        try {
            this.db.close();
        } finally {
            this.db = null;
        }
    }
}

module.exports = { QianchuanSnapshots };
