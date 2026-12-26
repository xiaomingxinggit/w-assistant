const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { ReportError } = require('./qianchuan-browser/network');

const title = '小助手同步';
const prefix = 'w-assistant-v1-';
const invalid = '小助手同步区的登记信息不完整或与应用不符，已暂停操作。';
const moved = '文件不在原来的小助手同步文件夹内，已暂停同步。';
const collision = '发现未登记或重复的小助手同步文件，已停止创建。';
const id = value => typeof value === 'string' && /^[\w-]{1,256}$/.test(value);
const slotName = slot => prefix + slot + '.json';
const shopSlot = shop => 'shop-' + createHash('sha256').update(shop).digest('hex');

function validUrl(value, path, token) {
    if (!id(token) || typeof value !== 'string' || !URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'feishu.cn' || url.hostname.endsWith('.feishu.cn')) &&
        !url.username && !url.password && !url.port && !url.search && !url.hash &&
        url.pathname.replace(/\/$/, '') === path + token;
}

function validWorkspace(workspace) {
    return validUrl(workspace?.folderUrl, '/drive/folder/', workspace?.folderToken) &&
        (workspace.personalRoot === undefined || (id(workspace.personalRoot) && !workspace.appOpenId)) &&
        (!workspace.appOpenId || /^ou_[\w-]{10,253}$/.test(workspace.appOpenId));
}

function validSheet({ sheetToken, url, hash, tabIds } = {}) {
    return validUrl(url, '/sheets/', sheetToken) && /^[a-f0-9]{64}$/.test(hash) &&
        Array.isArray(tabIds) && tabIds.length > 0 && new Set(tabIds).size === tabIds.length && tabIds.every(id);
}

function sealPending(sign, { proof, ...data }) {
    return { ...data, proof: sign('w-assistant/pending/' + JSON.stringify(data)) };
}

function verifyPending(sign, data) {
    return Boolean(data?.proof && data.proof === sealPending(sign, data).proof);
}

async function entries(request, folderToken) {
    const files = [], seen = new Set();
    const query = new URLSearchParams({ page_size: '200' });
    if (folderToken) query.set('folder_token', folderToken);
    for (;;) {
        const { data } = await request('/drive/v1/files?' + query);
        if (!Array.isArray(data?.files) || typeof data.has_more !== 'boolean') throw new ReportError(invalid);
        files.push(...data.files);
        if (!data.has_more) return files;
        const cursor = data.next_page_token;
        if (!data.files.length || !cursor || seen.has(cursor)) throw new ReportError(invalid);
        seen.add(cursor);
        query.set('page_token', cursor);
    }
}

function member(files, type, token, parent) {
    const matches = files.filter(file => file.token === token);
    const file = matches[0];
    return matches.length === 1 && file.type === type && file.parent_token === parent && !file.shortcut_info;
}

function indexFile(files, slot, root) {
    const matches = files.filter(file => file.name === slotName(slot));
    if (!matches.length) return null;
    const [file] = matches;
    if (matches.length !== 1 || !id(file.token) || !member(files, 'file', file.token, root)) throw new ReportError(collision);
    return file;
}

function verifyMarker(files, slot, root, original) {
    const now = indexFile(files, slot, root);
    if (!original || !now || now.token !== original.token || now.modified_time !== original.modified_time) {
        throw new ReportError(invalid);
    }
}

async function personalFolder(api) {
    const files = await entries(api.request);
    const matches = files.filter(f => f.name === title && (f.type === 'folder' || f.shortcut_info?.target_type === 'folder'));
    if (!matches.length) return null;
    const [folder] = matches;
    if (matches.length !== 1) throw new ReportError('个人云盘中有多个同名的「小助手同步」文件夹，请先核对。');
    const workspace = { personalRoot: api.personalRoot, folderToken: folder.token, folderUrl: folder.url };
    if (!validWorkspace(workspace) || !member(files, 'folder', folder.token, api.personalRoot) || folder.owner_id !== api.ownerId) {
        throw new ReportError('请核对个人云盘根目录中「小助手同步」文件夹的位置和所有者。');
    }
    return workspace;
}

async function verifyFolder(api, files, root, workspace) {
    const { folderToken, appOpenId } = workspace;
    if (workspace.personalRoot || api.personalRoot) {
        if (!api.personalRoot || workspace.personalRoot !== api.personalRoot ||
            (await personalFolder(api))?.folderToken !== folderToken) throw new ReportError(moved);
        return;
    }
    if (!member(files, 'folder', folderToken, root)) throw new ReportError(moved);
    if (appOpenId && (files.find(f => f.token === folderToken).owner_id !== appOpenId ||
        indexFile(files, 'workspace', root)?.owner_id !== appOpenId)) throw new ReportError(invalid);
}

async function loadIndex(api, { appId, ownerId }, root, files, slot, folderToken) {
    const { request, sign } = api.registry || api;
    const file = indexFile(files, slot, root);
    if (!file) return null;
    const bytes = await request('/drive/v1/files/' + file.token + '/download', undefined, true);
    let saved;
    try {
        if (bytes.length < 8192) saved = JSON.parse(bytes.toString('utf8'));
    } catch {}
    if (!saved?.proof || !saved.value) throw new ReportError(invalid);
    const { proof, ...record } = saved;
    if (proof !== sign('w-assistant/drive/' + JSON.stringify(record)) || record.version !== 1 || record.slot !== slot ||
        record.root !== root || record.appId !== appId || record.ownerId !== ownerId ||
        record.folderToken !== (folderToken || record.value.folderToken)) throw new ReportError(invalid);
    return record.value;
}

// 每个新文档仅登记一次。登记文件留在应用根目录，不随业务文件夹共享或转交。
async function saveIndex(api, { appId, ownerId }, root, workspace, slot, value, workspaceMarker) {
    const { folderToken } = workspace;
    const { request } = api.registry || api;
    const files = await entries(request);
    if (slot !== 'workspace') verifyMarker(files, 'workspace', root, workspaceMarker);
    if (workspace.personalRoot) await verifyFolder(api, files, root, workspace);
    else if (!member(files, 'folder', folderToken, root)) throw new ReportError(moved);
    if (indexFile(files, slot, root)) throw new ReportError(collision);
    const record = { version: 1, appId, ownerId, root, folderToken, slot, value };
    const proof = api.sign('w-assistant/drive/' + JSON.stringify(record));
    const file = new Blob([JSON.stringify({ ...record, proof })], { type: 'application/json' });
    const form = new FormData();
    form.append('file_name', slotName(slot));
    form.append('parent_type', 'explorer');
    form.append('parent_node', root);
    form.append('size', String(file.size));
    form.append('file', file, slotName(slot));
    const { data } = await request('/drive/v1/files/upload_all', form, false, 'POST', true);
    if (!id(data?.file_token)) throw new ReportError(invalid);
    for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await delay(300 * attempt);
        const current = await entries(request);
        const created = indexFile(current, slot, root);
        if (!created) continue;
        if (created.token !== data.file_token) throw new ReportError(collision);
        return current;
    }
    throw new ReportError(invalid);
}

function documents(api, owner, root, initial, workspace, unregistered = false) {
    const { folderToken } = workspace;
    const registry = api.registry || api;
    const workspaceMarker = indexFile(initial, 'workspace', root);
    let files = initial;
    const registered = new Map();
    async function load(slot) {
        const record = await loadIndex(api, owner, root, files, slot, folderToken);
        if (record) {
            const token = record.appToken || record.sheetToken;
            registered.set(token, { slot, marker: indexFile(files, slot, root), type: record.appToken ? 'bitable' : 'sheet' });
        }
        return record;
    }
    async function assertFile(type, token, retry = true) {
        if (!id(token)) throw new ReportError(invalid);
        for (let attempt = 0; attempt < (retry ? 4 : 1); attempt++) {
            if (attempt) await delay(300 * attempt);
            if (member(await entries(api.request, folderToken), type, token, folderToken)) return;
        }
        throw new ReportError(moved);
    }
    async function checkMissing(type, name, pending, previousUrl) {
        const children = await entries(api.request, folderToken);
        if (workspace.personalRoot) {
            const matches = children.filter(f => (f.type === type || f.shortcut_info?.target_type === type) &&
                f.name === (name || '直播间排班表') && (!previousUrl || validUrl(previousUrl, '/sheets/', f.token)));
            if (!matches.length) return null;
            const [file] = matches;
            if (matches.length !== 1 || !member(children, type, file.token, folderToken) || file.owner_id !== owner.ownerId ||
                !validUrl(file.url, type === 'bitable' ? '/base/' : '/sheets/', file.token)) {
                throw new ReportError('同步文件夹中的同名表格重复或归属不符，请核对。');
            }
            if (pending === file.token) return null;
            if (pending) throw new ReportError(collision);
            return { discovered: true, url: file.url, [type === 'bitable' ? 'appToken' : 'sheetToken']: file.token };
        }
        if (children.some(f => f.type === type && f.token !== pending && (!name || f.name === name))) {
            throw new ReportError(collision);
        }
        return null;
    }
    function generation(current = files) {
        const numbers = current.map(f => /^w-assistant-v1-sheet-(\d+)\.json$/.exec(f.name))
            .filter(Boolean).map(match => Number(match[1])).sort((a, b) => a - b);
        if (numbers.some((n, i) => n !== i + 1)) throw new ReportError(invalid);
        return numbers.length;
    }
    async function save(slot, value) {
        files = await saveIndex(api, owner, root, workspace, slot, value, workspaceMarker);
        if (!isDeepStrictEqual(await load(slot), value)) throw new ReportError(invalid);
    }
    return {
        workspace, assertFile, unregistered,
        async beforeWrite(type, token) {
            const saved = registered.get(token);
            if (!saved || saved.type !== type) throw new ReportError(invalid);
            const current = await entries(registry.request);
            await verifyFolder(api, current, root, workspace);
            // 云盘上传文件生成独立 token。每批写入前确认两份已验签的登记文件都仍是原件。
            verifyMarker(current, 'workspace', root, workspaceMarker);
            verifyMarker(current, saved.slot, root, saved.marker);
            if (type === 'sheet' && saved.slot !== 'sheet-' + generation(current)) throw new ReportError(invalid);
            await assertFile(type, token, false);
            const { data } = await api.request('/drive/v1/metas/batch_query', {
                request_docs: [{ doc_type: type, doc_token: token }]
            });
            if (data?.metas?.find(doc => doc.doc_token === token)?.owner_id !== owner.ownerId) {
                throw new ReportError('飞书文档所有者已变更，已暂停同步。');
            }
        },
        async getRoster(pending) {
            const found = await load('roster');
            if (!found) return checkMissing('bitable', '', pending);
            if (!validUrl(found.url, '/base/', found.appToken) || !id(found.tableId)) throw new ReportError(invalid);
            await assertFile('bitable', found.appToken, false);
            return found;
        },
        async saveRoster({ appToken, tableId, url }) {
            if (!validUrl(url, '/base/', appToken) || !id(tableId)) throw new ReportError(invalid);
            await assertFile('bitable', appToken);
            await save('roster', { appToken, tableId, url });
        },
        async getShop(shop, pending) {
            const found = await load(shopSlot(shop));
            if (!found) return checkMissing('bitable', shop + '-直播大屏', pending);
            if (!validUrl(found.url, '/base/', found.appToken) || !id(found.tables?.data) ||
                !id(found.tables.product) || found.tables.data === found.tables.product) throw new ReportError(invalid);
            await assertFile('bitable', found.appToken, false);
            return found;
        },
        async saveShop(shop, { appToken, tables, url }) {
            if (!validUrl(url, '/base/', appToken) || !id(tables?.data) || !id(tables.product) ||
                tables.data === tables.product) throw new ReportError(invalid);
            await assertFile('bitable', appToken);
            await save(shopSlot(shop), { appToken, url, tables: { data: tables.data, product: tables.product } });
        },
        async getSheet(pending, previousUrl) {
            const latest = generation();
            if (!latest) return checkMissing('sheet', '', pending, previousUrl);
            const found = await load('sheet-' + latest);
            if (!found || !validSheet(found)) throw new ReportError(invalid);
            await assertFile('sheet', found.sheetToken, false);
            return found;
        },
        async isPreviousSheet(url) {
            const last = generation() - 1;
            if (last < 1 || !url) return false;
            const prior = await loadIndex(api, owner, root, files, 'sheet-' + last, folderToken);
            return Boolean(prior && validSheet(prior) && prior.url === url);
        },
        async beforeImport(previousToken) {
            const current = await entries(registry.request);
            verifyMarker(current, 'workspace', root, workspaceMarker);
            await verifyFolder(api, current, root, workspace);
            const latest = generation(current);
            if (latest !== generation() || (latest && registered.get(previousToken)?.slot !== 'sheet-' + latest)) {
                throw new ReportError(invalid);
            }
            // 重装可能丢失本机导入任务。只在需要新建时查历史登记，拦住已受理但尚未登记的原件。
            const children = await entries(api.request, folderToken);
            const unverified = new Set(children.filter(f => f.type === 'sheet' && (!workspace.personalRoot ||
                f.name === '直播间排班表' || f.token === previousToken)).map(f => f.token));
            if (unverified.size > latest) throw new ReportError(collision);
            if (latest && !unverified.delete(previousToken)) throw new ReportError(moved);
            for (let n = latest - 1; n > 0 && unverified.size; n--) {
                const prior = await loadIndex(api, owner, root, current, 'sheet-' + n, folderToken);
                if (!prior || !validSheet(prior)) throw new ReportError(invalid);
                unverified.delete(prior.sheetToken);
            }
            if (unverified.size) throw new ReportError(collision);
        },
        async saveSheet({ sheetToken, url, hash, tabIds }) {
            const value = { sheetToken, url, hash, tabIds };
            if (!validSheet(value)) throw new ReportError(invalid);
            await assertFile('sheet', sheetToken);
            const latest = generation();
            const saved = latest && await load('sheet-' + latest);
            if (saved?.sheetToken === sheetToken) {
                if (!isDeepStrictEqual(value, saved)) throw new ReportError(invalid);
                return;
            }
            await save('sheet-' + (latest + 1), value);
        }
    };
}

async function readRoot(api) {
    const { request } = api.registry || api;
    const root = (await request('/drive/explorer/v2/root_folder/meta')).data?.token;
    if (!id(root)) throw new ReportError(invalid);
    return { root, files: await entries(request) };
}

async function needsPersonalDrive(api, owner, pending) {
    const { root, files } = await readRoot(api);
    const workspace = await loadIndex(api, owner, root, files, 'workspace') || pending?.workspace;
    return !workspace || Boolean(workspace.personalRoot);
}

async function inspectWorkspace(api, owner, pending) {
    const { root, files } = await readRoot(api);
    const workspace = await loadIndex(api, owner, root, files, 'workspace');
    if (!workspace) {
        const creating = pending?.initializing && verifyPending(api.sign, pending) && pending.workspace?.folderToken;
        if (files.some(file => file.name.startsWith(prefix) ||
            (file.type === 'folder' && file.name === title && file.token !== creating))) throw new ReportError(collision);
        if (api.personalRoot) {
            const existing = await personalFolder(api);
            if (existing) return documents(api, owner, root, files, existing, true);
        }
        return null;
    }
    if (!validWorkspace(workspace)) throw new ReportError(invalid);
    if (workspace.personalRoot && !api.personalRoot) throw new ReportError('此同步目录位于个人云盘，请使用扫码连接。');
    await verifyFolder(api, files, root, workspace);
    return documents(api, owner, root, files, workspace);
}

async function openWorkspace(api, owner) {
    if (!validWorkspace(owner.workspace)) throw new ReportError(invalid);
    const space = await inspectWorkspace(api, owner);
    if (!space || space.unregistered || !isDeepStrictEqual(space.workspace, owner.workspace)) throw new ReportError(invalid);
    return space;
}

async function createWorkspace(api, owner, pending, save = async () => {}, existing) {
    const found = await inspectWorkspace(api, owner, pending);
    if (found && !found.unregistered || found?.workspace.folderToken !== existing?.folderToken) throw new ReportError(collision);
    let state = pending;
    if (state) {
        if (!state.initializing || !verifyPending(api.sign, state) || state.appId !== owner.appId ||
            state.ownerId !== owner.ownerId || !validWorkspace(state.workspace)) throw new ReportError(invalid);
    } else if (found) {
        state = { workspace: found.workspace };
    } else {
        const { data } = await api.request('/drive/v1/files/create_folder', { name: title, folder_token: '' }, false, 'POST', true);
        const workspace = { folderToken: data?.token, folderUrl: data?.url };
        if (api.personalRoot) workspace.personalRoot = api.personalRoot;
        if (!validWorkspace(workspace)) throw new ReportError(invalid);
        state = { ...owner, initializing: true, workspace };
        await save(sealPending(api.sign, state));
    }
    const { workspace } = state;
    const { folderToken } = workspace;
    const { root, files } = await readRoot(api);
    if (workspace.personalRoot) {
        const current = await saveIndex(api, owner, root, workspace, 'workspace', workspace);
        if (!isDeepStrictEqual(await loadIndex(api, owner, root, current, 'workspace'), workspace)) throw new ReportError(invalid);
        return documents(api, owner, root, current, workspace);
    }
    if (!member(files, 'folder', folderToken, root) ||
        files.some(f => f.name === title && f.type === 'folder' && f.token !== folderToken)) throw new ReportError(collision);
    const appOwner = files.find(file => file.token === folderToken).owner_id;
    if (appOwner === owner.ownerId || (workspace.appOpenId && appOwner !== workspace.appOpenId)) throw new ReportError(invalid);
    if (/^ou_[\w-]{10,253}$/.test(appOwner)) workspace.appOpenId = appOwner;
    if (!state.shared) {
        await api.request('/drive/v1/permissions/' + folderToken + '/members?type=folder&need_notification=false',
            { member_type: 'openid', member_id: owner.ownerId, perm: 'view', type: 'user' });
        await save(sealPending(api.sign, { ...state, shared: true }));
    }
    const current = await saveIndex(api, owner, root, workspace, 'workspace', workspace);
    await verifyFolder(api, current, root, workspace);
    if (!isDeepStrictEqual(await loadIndex(api, owner, root, current, 'workspace'), workspace)) throw new ReportError(invalid);
    return documents(api, owner, root, current, workspace);
}

module.exports = { inspectWorkspace, createWorkspace, openWorkspace, validWorkspace, sealPending, verifyPending, needsPersonalDrive };
