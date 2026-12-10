const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch {}

function previousVersion(collectedAt, data, existing) {
    const identical = collectedAt === existing.collectedAt && data === existing.data;
    return { saved: false, outcome: identical ? 'up-to-date' : 'stale', collectedAt: existing.collectedAt };
}

function readFallback(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
        return null;
    }
}

class LivePerformanceSnapshots {
    constructor(dataDir) {
        this.dataDir = dataDir;
        this.dbPath = path.join(dataDir, 'qianchuan_live_performance.db');
        this.fallbackDir = path.join(dataDir, 'qianchuan_live_performance');
        this.db = null;
    }

    #database() {
        if (this.db) return this.db;
        fs.mkdirSync(this.dataDir, { recursive: true });
        const db = new DatabaseSync(this.dbPath);
        db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            CREATE TABLE IF NOT EXISTS live_performance (
                shop TEXT NOT NULL,
                date TEXT NOT NULL,
                start_date TEXT NOT NULL,
                end_date TEXT NOT NULL,
                collected_at TEXT NOT NULL,
                data TEXT NOT NULL,
                PRIMARY KEY (shop, date, start_date, end_date)
            );
            CREATE INDEX IF NOT EXISTS idx_live_performance_date ON live_performance (date);
        `);
        this.db = db;
        return db;
    }

    #fallbackFile({ shop, date, data: { startDate, endDate } }) {
        const shopKey = createHash('sha256').update(shop).digest('hex');
        return path.join(this.fallbackDir, date, `${shopKey}_${startDate}_${endDate}.json`);
    }

    #saveFallback(snapshot, payload) {
        const filename = this.#fallbackFile(snapshot);
        const existing = readFallback(filename);
        if (existing && existing.collectedAt >= snapshot.collectedAt) {
            return previousVersion(snapshot.collectedAt, payload, { ...existing, data: JSON.stringify(existing.data) });
        }
        fs.mkdirSync(path.dirname(filename), { recursive: true });
        const temporary = `${filename}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(temporary, JSON.stringify(snapshot));
            fs.renameSync(temporary, filename);
        } finally {
            fs.rmSync(temporary, { force: true });
        }
        return { saved: true, outcome: 'accepted', collectedAt: snapshot.collectedAt };
    }

    save(snapshot) {
        const { shop, date, collectedAt, data } = snapshot;
        const payload = JSON.stringify(data);
        if (!DatabaseSync) return this.#saveFallback(snapshot, payload);
        const db = this.#database();
        const keys = [shop, date, data.startDate, data.endDate];
        const result = db.prepare(`
            INSERT INTO live_performance (shop, date, start_date, end_date, collected_at, data)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT (shop, date, start_date, end_date) DO UPDATE SET
                collected_at = excluded.collected_at, data = excluded.data
            WHERE excluded.collected_at > live_performance.collected_at
        `).run(...keys, collectedAt, payload);
        if (result.changes) return { saved: true, outcome: 'accepted', collectedAt };
        const existing = db.prepare(`
            SELECT collected_at AS collectedAt, data FROM live_performance
            WHERE shop = ? AND date = ? AND start_date = ? AND end_date = ?
        `).get(...keys);
        return previousVersion(collectedAt, payload, existing);
    }

    #listFallback({ date, shop, startDate, endDate }) {
        if (!fs.existsSync(this.fallbackDir)) return [];
        const dates = date ? [date] : fs.readdirSync(this.fallbackDir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name)).map((entry) => entry.name);
        const snapshots = [];
        for (const day of dates) {
            const dir = path.join(this.fallbackDir, day);
            if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
            for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
                if (!file.isFile() || !file.name.endsWith('.json')) continue;
                const snapshot = readFallback(path.join(dir, file.name));
                if (!snapshot?.data || (shop && snapshot.shop !== shop) || (startDate && snapshot.data.startDate !== startDate)
                    || (endDate && snapshot.data.endDate !== endDate)) continue;
                snapshots.push(snapshot);
            }
        }
        return snapshots;
    }

    #listDatabase({ date, shop, startDate, endDate }) {
        if (!this.db && !fs.existsSync(this.dbPath)) return [];
        const filters = [['date', date], ['shop', shop], ['start_date', startDate], ['end_date', endDate]].filter(([, value]) => value);
        const where = filters.length ? `WHERE ${filters.map(([column]) => `${column} = ?`).join(' AND ')}` : '';
        const rows = this.#database().prepare(`
            SELECT shop, date, collected_at AS collectedAt, data FROM live_performance ${where}
        `).all(...filters.map(([, value]) => value));
        return rows.map(({ data, ...metadata }) => ({ ...metadata, data: JSON.parse(data) }));
    }

    list(filters = {}) {
        const snapshots = DatabaseSync ? this.#listDatabase(filters) : this.#listFallback(filters);
        return snapshots.sort((a, b) => b.date.localeCompare(a.date) || a.shop.localeCompare(b.shop) ||
            b.data.startDate.localeCompare(a.data.startDate) || b.data.endDate.localeCompare(a.data.endDate));
    }

    close() {
        this.db?.close();
        this.db = null;
    }
}

module.exports = { LivePerformanceSnapshots };
