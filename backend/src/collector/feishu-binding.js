const fs = require('node:fs/promises');
const path = require('node:path');
const { acquireLock, FeishuResourcesConflict } = require('../storage/settings');
const { Busy } = require('./browser-operations');
const { readState, target } = require('./feishu-setup');
const { shops } = require('./qianchuan-browser/shop');
const { bindingPath } = require('./live-archive/feishu');
const { root, locked } = require('./live-archive/store');

async function state(sync) {
    const [binding, setup, last, settings] = await Promise.all([
        readState(sync.binding), readState(sync.setup.file), readState(sync.file), sync.settings.read()
    ]);
    const current = [binding, setup].some(item => item?.version === 2 && item.workspace);
    const legacy = !current && (binding || setup || last || settings.resources?.some(r => r.id === 'ai-data-roster') ||
        (await Promise.all(shops.map(shop => fs.stat(bindingPath(sync.settings, shop)).catch(error => {
            if (error.code !== 'ENOENT') throw error;
        })))).some(Boolean));
    return { binding, setup, last, settings, legacy };
}

function matches(resource, { binding, setup, last, settings }) {
    if (resource.id === 'ai-data-roster') return true;
    const appId = binding?.appId || setup?.appId || settings.appId;
    const dest = target({ appId, hasAppSecret: true }, resource);
    return Boolean(dest && (dest.key === binding?.key || dest.key === last?.key ||
        (dest.appToken === setup?.appToken && dest.tableId === setup?.tableId)));
}

async function clear(sync, url, expectedRevision) {
    const { settings } = sync;
    const task = path.join(root(settings), 'task.json');
    const lock = sync.file + '.lock';
    const migrating = url === undefined;
    await locked(task + '.lock', async () => {
        try { await acquireLock(lock); }
        catch { throw new Busy('另一窗口正在同步排班，请稍后重试。'); }
        try {
            const { revision, pending } = await settings.registration();
            const previous = await state(sync);
            const { binding, setup, legacy } = previous;
            if (migrating && !legacy) return;
            if (!migrating) {
                const dest = await sync.destination();
                if (revision !== expectedRevision || (dest?.url || '') !== url || (!dest && !pending && !binding && !setup)) {
                    throw new Busy('飞书绑定已变化，请重新打开设置。');
                }
            }
            // 只删除本地关联和可继续的任务指针。原件、采集明细及云端文档均不在清理范围内。
            await settings.patch({ resources: async current => {
                if (binding || setup || legacy) {
                    for (const file of [task, ...shops.map(shop => bindingPath(settings, shop)),
                        sync.file, sync.setup.file, sync.binding]) {
                        await fs.rm(file, { force: true });
                    }
                }
                return current.resources.filter(r => !matches(r, previous));
            } }, { revision, connection: 'disconnect' });
            sync.setup.offer = null;
            sync.job = { state: 'idle', message: '' };
        } catch (error) {
            if (error instanceof FeishuResourcesConflict) throw new Busy(error.message);
            throw error;
        } finally {
            await fs.rm(lock, { force: true });
        }
    });
}

async function removeLegacy(sync) {
    if ((await state(sync)).legacy) await clear(sync);
}

module.exports = { removeLegacy, clear };
