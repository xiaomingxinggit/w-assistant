const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function associationKey({ id, startDate, endDate }) {
    return JSON.stringify([id, startDate, endDate]);
}

class QianchuanSnapshots {
    constructor(dataDir) {
        this.baseDir = dataDir;
        this.dbPath = path.join(dataDir, 'qianchuan_snapshots.db');
        this.db = null;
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

    save({ shop, date, kind, collectedAt, data }) {
        const db = this.#ensureDb();
        const existing = db.prepare(
            'SELECT collected_at, payload_json FROM qianchuan_snapshots WHERE shop = ? AND date = ? AND kind = ?'
        ).get(shop, date, kind);

        let nextCollectedAt = collectedAt;
        let payload = { data };

        if (kind === 'associations') {
            const previous = existing ? JSON.parse(existing.payload_json) : null;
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
            if (existing && !changed) return false;
            if (collectedTimes.size) {
                nextCollectedAt = [...collectedTimes.values()].reduce((last, time) => last > time ? last : time);
            }
            payload = { data: { ...data, items: [...items.values()] }, collectedTimes: [...collectedTimes] };
        } else if (existing && existing.collected_at > collectedAt) {
            return false;
        }

        db.prepare(`
            INSERT INTO qianchuan_snapshots (shop, date, kind, collected_at, payload_json)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (shop, date, kind) DO UPDATE SET
                collected_at = excluded.collected_at,
                payload_json = excluded.payload_json
        `).run(shop, date, kind, nextCollectedAt, JSON.stringify(payload));
        return true;
    }

    list({ date, shop } = {}) {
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
