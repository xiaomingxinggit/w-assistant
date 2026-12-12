const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

let DatabaseSync;
try {
    ({ DatabaseSync } = require('node:sqlite'));
} catch (error) {
    if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
}

const reportId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function writeJson(file, data) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
        fs.writeFileSync(temporary, JSON.stringify(data), { flag: 'wx' });
        fs.renameSync(temporary, file);
    } finally {
        fs.rmSync(temporary, { force: true });
    }
}

function listFiles(dir) {
    const folder = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!folder) return [];
    if (!folder.isDirectory()) throw new Error('榜单存储目录无效');
    const file = path.join(dir, 'index.json');
    const index = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!index) return [];
    if (!index.isFile()) throw new Error('榜单索引文件无效');
    const items = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(items) || !items.every(item => typeof item?.id === 'string' && reportId.test(item.id))) {
        throw new Error('榜单索引数据无效');
    }
    const files = new Set(fs.readdirSync(dir, { withFileTypes: true }).filter(file => file.isFile()).map(file => file.name));
    return items.filter(item => files.has(item.id + '.json'));
}

class IndustryReports {
    constructor(dataDir) {
        this.file = path.join(dataDir, 'industry_rankings.db');
        this.fallbackDir = path.join(dataDir, 'industry_rankings');
    }

    database() {
        if (this.db) return this.db;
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
        if (!DatabaseSync) {
            const dir = this.fallbackDir;
            fs.mkdirSync(dir, { recursive: true });
            const history = listFiles(dir);
            const file = path.join(dir, id + '.json');
            // 索引最后发布，未完成的详情不能出现在历史和导出中。
            writeJson(file, { columns, rows });
            try {
                writeJson(path.join(dir, 'index.json'), [{ ...metadata, id }, ...history]);
            } catch (error) {
                fs.rmSync(file, { force: true });
                throw error;
            }
            return id;
        }
        this.database().prepare('INSERT INTO industry_reports (id, metadata, details) VALUES (?, ?, ?)')
            .run(id, JSON.stringify(metadata), JSON.stringify({ columns, rows }));
        return id;
    }

    list() {
        if (!DatabaseSync) return listFiles(this.fallbackDir);
        return this.database().prepare('SELECT id, metadata FROM industry_reports ORDER BY rowid DESC')
            .all().map(({ id, metadata }) => ({ id, ...JSON.parse(metadata) }));
    }

    read(id) {
        if (!DatabaseSync) {
            const metadata = this.list().find(item => item.id === id);
            if (!metadata) return null;
            try {
                const details = JSON.parse(fs.readFileSync(path.join(this.fallbackDir, id + '.json'), 'utf8'));
                if (!Array.isArray(details?.columns) || !Array.isArray(details.rows)) return null;
                return { ...metadata, columns: details.columns, rows: details.rows };
            } catch (error) {
                if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
                throw error;
            }
        }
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
