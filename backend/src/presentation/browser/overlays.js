const fs = require('node:fs/promises');
const path = require('node:path');
const { sites } = require('./navigation');

const businessSites = new Set(Object.values(sites).map(url => new URL(url).hostname));

class OverlayArchive {
    constructor(directory) {
        this.file = path.join(directory, 'overlay-samples.jsonl');
        this.pending = Promise.resolve();
    }

    async record({ site, source }, sample) {
        const { kind, guard, width, height, buttons, hasMask } = sample ?? {};
        if (!businessSites.has(site) || !['task', 'manual'].includes(source) ||
            !['dialog', 'floating', 'mask'].includes(kind) ||
            !['none', 'auth', 'form', 'business', 'loading', 'unknown'].includes(guard) ||
            ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 1000000) ||
            !Number.isInteger(buttons) || buttons < 0 || buttons > 1000 || typeof hasMask !== 'boolean') return false;

        // 只接收固定分类和结构统计。多店同时出现时按到达顺序写入。
        const line = JSON.stringify({ created: Date.now(), site, source, kind, guard, width, height, buttons, hasMask });
        this.pending = this.pending.then(async () => {
            await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
            await fs.appendFile(this.file, line + '\n', { mode: 0o600, flush: true });
            return true;
        }).catch(() => false);
        return this.pending;
    }

    bind(wc, group) {
        let revision = 0;
        wc.on('did-start-navigation', (_event, _url, _inPlace, main) => { if (main) revision++; });
        wc.ipc.handle('browser:overlay', async (event, sample) => {
            const current = revision;
            const trusted = () => !group.ending && !wc.isDestroyed() && event.sender === wc &&
                event.senderFrame === wc.mainFrame && revision === current && wc.getURL().startsWith('https://');
            if (!trusted()) return false;
            const meta = { site: new URL(wc.getURL()).hostname, source: group.source };
            return await this.record(meta, sample) && trusted();
        });
    }
}

module.exports = { OverlayArchive };
