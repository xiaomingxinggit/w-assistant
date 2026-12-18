const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { acquireLock } = require('../storage/settings');
const { Busy } = require('./browser-operations');
const { ReportError } = require('./qianchuan-browser/network');
const { connectFeishu, rosterTable, verifyRosterFields } = require('./feishu-base');
const { transferCreatedDocument } = require('./feishu-sheet');
const { save } = require('./live-archive/store');

const validId = id => typeof id === 'string' && /^[\w-]{1,256}$/.test(id);
const changed = '应用或接收人已变更，请重新核对。';
const uncertain = '上次建表结果不确定，请先核对飞书应用云盘，避免重复创建。';
const conflict = '本机已有其他排班绑定，请恢复原应用和链接，或使用独立的 Windows 账号。';

function target(settings, resource) {
    if (!resource || !settings.appId || !settings.hasAppSecret) return null;
    const { appToken, tableId, documentUrl } = resource;
    if (![appToken, tableId].every(validId)) return null;
    const url = URL.canParse(documentUrl) && new URL(documentUrl);
    if (!url || url.protocol !== 'https:' || !url.hostname.endsWith('.feishu.cn') || url.port || url.username || url.password ||
        url.pathname.replace(/\/$/, '') !== '/base/' + appToken) return null;
    const key = createHash('sha256').update([settings.appId, appToken, tableId].join('/')).digest('hex');
    return { key, appToken, tableId, url: url.origin + '/base/' + appToken + '?table=' + tableId };
}

async function readState(file) {
    try {
        const data = JSON.parse(await fs.readFile(file, 'utf8'));
        if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch (error) {
        if (error.code === 'ENOENT') return null;
    }
    throw new ReportError('无法读取排班绑定，请检查飞书设置。');
}

async function identify(sync, appId, signal) {
    let config;
    try { config = await sync.settings.connectionConfig({}, signal); }
    catch { throw new ReportError('无法读取本机凭证，请重新保存 App Secret。'); }
    if (config.appId !== appId || !validId(appId)) throw new ReportError(changed);
    const api = await connectFeishu(config, sync.fetchImpl, signal);
    let app;
    try {
        app = (await api.request('/application/v6/applications/' + appId + '?lang=zh_cn&user_id_type=open_id')).data?.app;
    } catch (error) {
        if (!error.rejectedByService) throw error;
        throw new ReportError('无法核对应用所有者，请开通 application:application:self_manage 权限并发布应用。');
    }
    if (app?.app_id !== appId || app.owner?.type !== 2 || !/^ou_[\w-]{10,}$/.test(app.owner.owner_id)) {
        throw new ReportError('未查到应用的个人所有者，请核对飞书应用。');
    }
    const label = name => typeof name === 'string' ? name.replaceAll('\u00b7', ' ').trim().slice(0, 128) : '';
    return { api, ownerId: app.owner.owner_id, appName: label(app.app_name) || appId, ownerName: label(app.owner.name) };
}

async function createBase(file, owner, request) {
    // 建表接口没有幂等键。只有飞书明确拒绝时才能安全地重新提交。
    await save(file, { ...owner, creating: true });
    let app;
    try {
        app = (await request('/bitable/v1/apps', { name: rosterTable.name, time_zone: 'Asia/Shanghai' }, false, 'POST', true)).data?.app;
    } catch (error) {
        if (!error.rejectedByService) throw new ReportError(uncertain);
        await fs.rm(file, { force: true });
        throw error;
    }
    if (!validId(app?.app_token)) throw new ReportError(uncertain);
    const state = { ...owner, appToken: app.app_token, url: app.url, defaultTableId: app.default_table_id };
    await save(file, state);
    return state;
}

async function prepareBase(file, pending, owner, { request, list }) {
    const state = pending || await createBase(file, owner, request);
    const { appToken, defaultTableId } = state;
    if (!validId(appToken)) throw new ReportError(uncertain);
    const base = '/bitable/v1/apps/' + appToken;
    const app = (await request(base)).data?.app;
    if (app?.app_token !== appToken) throw new ReportError('请核对新建的排班多维表格。');
    const documentUrl = app.url || state.url;
    const tables = await list(base + '/tables');
    if (!state.tableId) {
        const found = tables.filter(t => t.name === rosterTable.name && t.table_id !== defaultTableId);
        if (found.length > 1) throw new ReportError('发现多个排班子表，请核对后重试。');
        state.tableId = found[0]?.table_id || (await request(base + '/tables', { table: rosterTable })).data?.table_id;
        if (!validId(state.tableId) || state.tableId === defaultTableId) throw new ReportError('未取得新建排班子表的标识。');
        await save(file, state);
    }
    const resource = { id: randomUUID(), appToken, tableId: state.tableId, documentUrl };
    const dest = target({ ...owner, hasAppSecret: true }, resource);
    if (!dest || state.tableId === defaultTableId) throw new ReportError('请核对新建的排班表链接。');
    verifyRosterFields(await list(base + '/tables/' + state.tableId + '/fields'));
    if (validId(defaultTableId) && tables.some(t => t.table_id === defaultTableId)) {
        const initial = base + '/tables/' + defaultTableId;
        const rows = await list(initial + '/records');
        if (rows.every(row => row.fields && Object.values(row.fields).every(v => v == null || v === ''))) {
            await request(initial, undefined, false, 'DELETE');
        }
    }
    await transferCreatedDocument(request, 'bitable', appToken, owner, true);
    return { resource: { ...resource, documentUrl: dest.url }, key: dest.key };
}

class FeishuSetup {
    constructor(sync) {
        this.sync = sync;
        this.file = path.join(sync.settings.directory, 'feishu-roster-setup.json');
    }

    async state(settings) {
        if (!settings.appId || !settings.hasAppSecret) throw new ReportError('请先保存飞书应用凭证。');
        const pending = await readState(this.file);
        if (pending?.creating) throw new ReportError(uncertain);
        if (pending && pending.appId !== settings.appId) throw new ReportError(conflict);
        const binding = await readState(this.sync.binding);
        if (binding && (!pending || pending.ownerId !== binding.ownerId || binding.appId !== settings.appId ||
            target(settings, { ...pending, documentUrl: pending.url })?.key !== binding.key)) throw new ReportError(conflict);
        if (settings.resources.some(r => r.id === 'ai-data-roster') || await readState(this.sync.file)) throw new ReportError(conflict);
        return pending;
    }

    async run(body) {
        const confirm = Object.keys(body).length > 0;
        const offer = this.offer;
        if (confirm) {
            if (Object.keys(body).length !== 1 || !offer || body.ticket !== offer.ticket || Date.now() >= offer.expires) {
                throw new ReportError('请重新核对应用所有者后确认。');
            }
            this.offer = null;
        }
        const { sync } = this;
        if (sync.closed || sync.operation) throw new Busy('请等待当前同步结束。');
        return sync.browser.run(new AbortController(), async signal => {
            if (!confirm) {
                if (await sync.destination()) return { configured: true };
                const settings = await sync.settings.read();
                const pending = await this.state(settings);
                const { appId } = settings;
                const { appName, ownerId, ownerName } = await identify(sync, appId, signal);
                if (pending && pending.ownerId !== ownerId) throw new ReportError(changed);
                const ticket = randomUUID();
                this.offer = { appId, ownerId, ticket, expires: Date.now() + 5 * 60000 };
                return { appName, ownerId, ownerName, ticket, resume: Boolean(pending) };
            }
            const lock = sync.file + '.lock';
            try { await acquireLock(lock); }
            catch { throw new Busy('另一窗口正在同步排班，请稍后重试。'); }
            try {
                await sync.settings.patch({ resources: async settings => {
                    if (settings.appId !== offer.appId) throw new ReportError(changed);
                    if (await sync.destination()) throw new Busy('排班表已绑定，请重新打开设置。');
                    const pending = await this.state(settings);
                    const { appId } = settings;
                    const { api, ownerId } = await identify(sync, appId, signal);
                    if (ownerId !== offer.ownerId || (pending && pending.ownerId !== ownerId)) throw new ReportError(changed);
                    const owner = { appId, ownerId };
                    const { resource, key } = await prepareBase(this.file, pending, owner, api);
                    await save(sync.binding, { ...owner, key, baseToken: resource.appToken });
                    return [...settings.resources, resource];
                } });
                await fs.rm(this.file, { force: true });
                return { configured: true };
            } finally {
                await fs.rm(lock, { force: true });
            }
        });
    }
}

module.exports = { FeishuSetup, target, readState };
