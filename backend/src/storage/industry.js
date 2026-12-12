const path = require('node:path');
const { randomUUID } = require('node:crypto');

class IndustryReports {
    constructor(dataDir) {
        this.file = path.join(dataDir, 'industry_rankings.db');
    }

    database() {
        if (this.db) return this.db;
        const { DatabaseSync } = require('node:sqlite');
        const db = new DatabaseSync(this.file);
        try {
            db.exec(`
                CREATE TABLE IF NOT EXISTS industry_reports (
                    id TEXT PRIMARY KEY,
                    metadata TEXT NOT NULL,
                    details TEXT NOT NULL
                )
            `);
            this.db = db;
            return db;
        } catch (error) {
            db.close();
            throw error;
        }
    }

    save({ columns, rows, ...metadata }) {
        const id = randomUUID();
        this.database().prepare('INSERT INTO industry_reports (id, metadata, details) VALUES (?, ?, ?)')
            .run(id, JSON.stringify(metadata), JSON.stringify({ columns, rows }));
        return id;
    }

    list() {
        return this.database().prepare('SELECT id, metadata FROM industry_reports ORDER BY rowid DESC')
            .all().map(({ id, metadata }) => ({ id, ...JSON.parse(metadata) }));
    }

    read(id) {
        const entry = this.database().prepare('SELECT metadata, details FROM industry_reports WHERE id = ?').get(id);
        if (!entry) return null;
        return { id, ...JSON.parse(entry.metadata), ...JSON.parse(entry.details) };
    }

    close() {
        this.db?.close();
        this.db = null;
    }
}

module.exports = { IndustryReports };
