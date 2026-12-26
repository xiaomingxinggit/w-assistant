const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { acquireLock, FeishuResourcesConflict } = require('../storage/settings');
const { Busy } = require('./browser-operations');
const { ReportError } = require('./qianchuan-browser/network');
const { connectFeishu, rosterTable, verifyRosterFields } = require('./feishu-base');
const { assertAppOwned, transferCreatedDocument } = require('./feishu-sheet');
const { inspectWorkspace, createWorkspace, sealPending, verifyPending } = require('./feishu-workspace');
const { registrationScopes, driveScopes } = require('./feishu-registration');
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

async function identify(sync, appId, signal, credentials) {
    let config;
    try { config = credentials ?? await sync.settings.connectionConfig({}, signal); }
    catch { throw new ReportError('无法读取本机凭证，请重新保存 App Secret。'); }
    if (config.appId !== appId || !validId(appId)) throw new ReportError(changed);
    const api = await connectFeishu(config, sync.fetchImpl, signal);
    let app;
    try {
        app = (await api.request('/application/v6/applications/' + appId + '?lang=zh_cn&user_id_type=open_id')).data?.app;
    } catch (error) {
        if (error.permissionDenied) error.message = '无法核对应用所有者，请开通 application:application:self_manage 权限并发布应用。';
        throw error;
    }
    if (app?.app_id !== appId || app.owner?.type !== 2 || !/^ou_[\w-]{10,}$/.test(app.owner.owner_id)) {
        throw new ReportError('未查到应用的个人所有者，请核对飞书应用。');
    }
    const label = name => typeof name === 'string' ? name.replaceAll('\u00b7', ' ').trim().slice(0, 128) : '';
    return { api, ownerId: app.owner.owner_id, appName: label(app.app_name) || appId, ownerName: label(app.owner.name),
        scopes: app.scopes };
}

function checkScopes(scopes, personal = false) {
    if (!Array.isArray(scopes)) return;
    const granted = new Set(scopes.filter(s => !s?.token_types || s.token_types.includes('tenant')).map(s => s?.scope));
    // 应用身份的 drive:drive 涵盖电子表格读写。个人授权须与扫码请求的权限一致。
    const missing = registrationScopes.filter(s => !granted.has(s) && s !== 'application:application:self_manage' &&
        !(s === 'sheets:spreadsheet' && granted.has('drive:drive')));
    if (personal) {
        const user = new Set(scopes.filter(s => !s?.token_types || s.token_types.includes('user')).map(s => s?.scope));
        const needed = driveScopes.filter(s => !user.has(s));
        if (needed.length) missing.push('用户身份 ' + needed.join(' '));
    }
    if (missing.length) {
        const error = new ReportError('请开通并发布应用权限 ' + missing.join(' '));
        error.permissionDenied = true;
        throw error;
    }
}

async function createBase(file, owner, { request, sign }) {
    // 建表接口没有幂等键。只有飞书明确拒绝时才能安全地重新提交。
    await save(file, sealPending(sign, { ...owner, creating: true }));
    let app;
    try {
        const body = { name: rosterTable.name, time_zone: 'Asia/Shanghai', folder_token: owner.workspace.folderToken };
        app = (await request('/bitable/v1/apps', body, false, 'POST', true)).data?.app;
    } catch (error) {
        if (!error.rejectedByService) throw new ReportError(uncertain);
        await fs.rm(file, { force: true });
        throw error;
    }
    if (!validId(app?.app_token)) throw new ReportError(uncertain);
    const state = { ...owner, appToken: app.app_token, url: app.url, defaultTableId: app.default_table_id };
    await save(file, sealPending(sign, state));
    return state;
}

async function prepareBase(file, owner, api, { space, pending, roster }) {
    const { request, list, sign } = api;
    const state = roster ? { ...owner, ...roster } : (pending?.appToken ? pending : await createBase(file, owner, api));
    const { appToken, defaultTableId } = state;
    if (!validId(appToken)) throw new ReportError(uncertain);
    if (!roster || roster.discovered) await space.assertFile('bitable', appToken);
    const base = '/bitable/v1/apps/' + appToken;
    const app = (await request(base)).data?.app;
    if (app?.app_token !== appToken || (app.folder_token && app.folder_token !== owner.workspace.folderToken)) {
        throw new ReportError('请核对小助手同步文件夹中的排班多维表格。');
    }
    const documentUrl = app.url || state.url;
    const tables = await list(base + '/tables');
    if (state.tableId) {
        if (!tables.some(t => t.table_id === state.tableId)) throw new ReportError('未找到原排班子表，已暂停同步。');
    } else {
        await assertAppOwned(request, 'bitable', appToken, owner);
        if (tables.some(t => t.name === rosterTable.name && t.table_id !== defaultTableId)) {
            throw new ReportError('发现未登记的排班子表，已停止创建。');
        }
        state.tableId = (await request(base + '/tables', { table: rosterTable })).data?.table_id;
        if (!validId(state.tableId) || state.tableId === defaultTableId) throw new ReportError('未取得新建排班子表的标识。');
        await save(file, sealPending(sign, state));
    }
    const resource = { id: randomUUID(), appToken, tableId: state.tableId, documentUrl };
    const dest = target({ ...owner, hasAppSecret: true }, resource);
    if (!dest || state.tableId === defaultTableId) throw new ReportError('请核对排班表链接。');
    verifyRosterFields(await list(base + '/tables/' + state.tableId + '/fields'));
    if (!roster && !state.prepared) {
        if (validId(defaultTableId) && tables.some(t => t.table_id === defaultTableId)) {
            await assertAppOwned(request, 'bitable', appToken, owner);
            const initial = base + '/tables/' + defaultTableId;
            const rows = await list(initial + '/records');
            if (rows.every(row => row.fields && Object.values(row.fields).every(v => v == null || v === ''))) {
                await request(initial, undefined, false, 'DELETE');
            }
        }
        await save(file, sealPending(sign, { ...state, prepared: true }));
    }
    await transferCreatedDocument(request, 'bitable', appToken, owner, !roster && !state.discovered);
    if (!roster || roster.discovered) {
        await space.saveRoster({ appToken, tableId: state.tableId, url: dest.url.split('?')[0] });
    } else if (!owner.workspace.personalRoot) {
        const sheet = await space.getSheet();
        if (sheet) await transferCreatedDocument(request, 'sheet', sheet.sheetToken, owner, false);
    }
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
        if (binding && (binding.appId !== settings.appId || (pending && (pending.ownerId !== binding.ownerId ||
            target(settings, { ...pending, documentUrl: pending.url })?.key !== binding.key)))) throw new ReportError(conflict);
        const last = await readState(this.sync.file);
        if (last && last.key !== binding?.key) throw new ReportError(conflict);
        return { pending, binding };
    }

    async inspect(appId, { api, ownerId, scopes }, { pending, binding }) {
        checkScopes(scopes, Boolean(api.personalRoot));
        if (pending && (pending.ownerId !== ownerId || !verifyPending(api.sign, pending))) throw new ReportError(changed);
        const owner = { appId, ownerId, version: 2 };
        const space = await inspectWorkspace(api, owner, pending);
        if (pending && !pending.initializing && !space) throw new ReportError(conflict);
        if (space && pending && space.workspace.folderToken !== pending.workspace?.folderToken) throw new ReportError(conflict);
        const roster = await space?.getRoster(pending?.appToken);
        if (roster?.discovered) {
            const path = '/bitable/v1/apps/' + roster.appToken + '/tables';
            const tables = (await api.list(path)).filter(table => table.name === rosterTable.name);
            if (tables.length > 1) throw new ReportError('有多个同名排班子表，请先核对。');
            if (tables.length) {
                roster.tableId = tables[0].table_id;
                if (!validId(roster.tableId)) throw new ReportError(conflict);
                verifyRosterFields(await api.list(path + '/' + roster.tableId + '/fields'));
            }
        }
        if (binding) {
            const dest = roster && target({ appId, hasAppSecret: true }, { ...roster, documentUrl: roster.url });
            if (!dest || binding.key !== dest.key || binding.ownerId !== ownerId || binding.baseToken !== roster.appToken ||
                binding.workspace?.folderToken !== space.workspace.folderToken) throw new ReportError(conflict);
        }
        if (roster && pending?.appToken && (pending.appToken !== roster.appToken || pending.tableId !== roster.tableId)) {
            throw new ReportError(conflict);
        }
        const selection = [api.personalRoot, space?.workspace.folderToken, space?.unregistered, roster?.discovered,
            roster?.appToken, roster?.tableId, pending?.proof].join('/');
        return { owner, space, roster, pending, selection, restore: Boolean(roster?.tableId), resume: Boolean(pending && !roster) };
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
            if (confirm) return this.create(offer, signal);
            if (await sync.destination()) return { configured: true };
            const { revision, pending: registration } = await sync.settings.registration();
            if (registration) throw new Busy('请先继续或解除扫码连接。');
            const settings = await sync.settings.read();
            const local = await this.state(settings);
            const { appId } = settings;
            const identity = await identify(sync, appId, signal);
            const { appName, ownerId, ownerName } = identity;
            const { selection, resume, restore } = await this.inspect(appId, identity, local);
            const ticket = randomUUID();
            this.offer = { appId, ownerId, ticket, revision, selection, expires: Date.now() + 5 * 60000 };
            return { appName, ownerId, ownerName, ticket, resume, restore };
        });
    }

    async create(offer, signal, credentials) {
        const { sync } = this;
        const lock = sync.file + '.lock';
        try { await acquireLock(lock); }
        catch { throw new Busy('另一窗口正在同步排班，请稍后重试。'); }
        try {
            const changes = credentials ? { appId: credentials.appId } : {};
            await sync.settings.patch({ ...changes, resources: async current => {
                const settings = credentials ? { ...current, appId: credentials.appId, hasAppSecret: true } : current;
                if (settings.appId !== offer.appId) throw new ReportError(changed);
                if (await sync.destination()) throw new Busy('排班表已绑定，请重新打开设置。');
                const local = await this.state(settings);
                const { appId } = settings;
                const identity = await identify(sync, appId, signal, credentials);
                const { ownerId } = identity;
                if (ownerId !== offer.ownerId) throw new ReportError(changed);
                if (offer.drive) identity.api = await identity.api.personalDrive(offer.drive.accessToken, ownerId);
                const { api } = identity;
                const plan = await this.inspect(appId, identity, local);
                if (plan.selection !== offer.selection) throw new ReportError('飞书同步区已变化，请重新确认。');
                if (!plan.space || plan.space.unregistered) {
                    plan.space = await createWorkspace(api, plan.owner, plan.pending, data => save(this.file, data), plan.space?.workspace);
                }
                const owner = { ...plan.owner, workspace: plan.space.workspace };
                const { resource, key } = await prepareBase(this.file, owner, api, plan);
                if (!local.binding) await save(sync.binding, { ...owner, key, baseToken: resource.appToken });
                if (current.resources.some(item => target(settings, item)?.key === key)) return current.resources;
                return [...current.resources, resource];
            } }, { revision: offer.revision, connection: credentials ? 'activate' : undefined, drive: offer.drive });
            await fs.rm(this.file, { force: true });
            return { configured: true };
        } catch (error) {
            if (error instanceof FeishuResourcesConflict) throw new ReportError(changed);
            throw error;
        } finally {
            await fs.rm(lock, { force: true });
        }
    }
}

module.exports = { FeishuSetup, target, readState, identify, checkScopes };
