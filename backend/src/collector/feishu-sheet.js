const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { isDeepStrictEqual } = require('node:util');
const { ReportError } = require('./qianchuan-browser/network');
const { sealPending, verifyPending } = require('./feishu-workspace');

const id = /^[a-zA-Z0-9_-]{1,256}$/;
const layoutError = '飞书电子表格版式与原件不符，请检查工作表名称、顺序和合并区域。';
const mismatch = '飞书电子表格内容核对失败，请检查原件后重试。';
const bindingError = '飞书电子表格与云端登记不一致，请核对绑定。';
const importTasks = '/drive/v1/import_tasks';
const uncertain = '上次导入结果不确定，请先核对飞书同步文件夹，避免重复建表。';

class SheetMismatch extends ReportError {}

function validSheetUrl(url, token) {
    if (!token || !id.test(token) || !URL.canParse(url)) return false;
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.endsWith('.feishu.cn') && !parsed.port &&
        !parsed.username && !parsed.password && parsed.pathname === '/sheets/' + token && !parsed.search && !parsed.hash;
}

async function owner(request, type, token) {
    const { data } = await request('/drive/v1/metas/batch_query', {
        request_docs: [{ doc_token: token, doc_type: type }], with_url: true
    });
    return data?.metas?.find(entry => entry.doc_token === token)?.owner_id;
}

async function documentAccess(request, type, token, { appId, ownerId, workspace }, newlyCreated) {
    const appOpenId = workspace?.appOpenId;
    if (!['sheet', 'bitable'].includes(type) || !token || !id.test(token) || !appId || !id.test(appId) ||
        !/^ou_[\w-]{10,}$/.test(ownerId) || (appOpenId !== undefined &&
            (appOpenId === ownerId || !/^ou_[\w-]{10,}$/.test(appOpenId)))) {
        throw new ReportError('请核对新建文档和所有者。');
    }
    if (workspace?.personalRoot) {
        if (await owner(request, type, token) !== ownerId) throw new ReportError('飞书文档所有者不一致，已暂停同步。');
        return { personal: true };
    }
    const isApp = value => value === appId || (appOpenId !== undefined && value === appOpenId);
    const members = '/drive/v1/permissions/' + token + '/members';
    const list = async () => (await request(members + '?type=' + type)).data?.items || [];
    let current, createdByApp = false;
    // 新建文档的所有权和协作者信息分别生效，元数据中也可能只有应用的 Open ID。
    for (let attempt = 0; attempt < (newlyCreated ? 4 : 1); attempt++) {
        if (attempt) await delay(500 * attempt);
        current = await owner(request, type, token);
        if (!newlyCreated || current === ownerId) break;
        if (isApp(current)) {
            createdByApp = true;
            break;
        }
        if (!/^ou_[\w-]{10,}$/.test(current)) continue;
        if (appOpenId) break;
        const roles = await list();
        if (!roles.length) continue;
        createdByApp = roles.some(m => m.member_type === 'appid' && m.member_id === appId && m.perm === 'full_access') &&
            roles.every(m => m.member_id === appId || (m.member_id === ownerId && ['view', 'edit'].includes(m.perm)));
        if (createdByApp || roles.some(m => m.member_id !== appId && m.member_id !== ownerId)) break;
    }
    return { members, list, current, createdByApp, isApp };
}

async function assertAppOwned(request, type, token, binding) {
    const { createdByApp, personal } = await documentAccess(request, type, token, binding, true);
    if (!personal && !createdByApp) throw new ReportError('飞书文档所有者不是当前应用，已暂停建表。');
}

async function transferCreatedDocument(request, type, token, binding, newlyCreated = false) {
    const { ownerId } = binding;
    const access = await documentAccess(request, type, token, binding, newlyCreated);
    const { members, list, createdByApp, isApp } = access;
    let { current } = access;
    if (createdByApp || (access.personal && newlyCreated)) {
        await request('/drive/v2/permissions/' + token + '/public?type=' + type,
            { external_access_entity: 'closed', link_share_entity: 'closed' }, false, 'PATCH');
    }
    if (access.personal) return;
    if (createdByApp) {
        if (!(await list()).some(member => member.member_id === ownerId && ['edit', 'full_access'].includes(member.perm))) {
            await request(members + '?type=' + type + '&need_notification=false',
                { member_type: 'openid', member_id: ownerId, perm: 'edit', type: 'user' });
        }
        await request(members + '/transfer_owner?type=' + type +
            '&need_notification=false&remove_old_owner=false&old_owner_perm=edit&stay_put=true',
        { member_type: 'openid', member_id: ownerId });
    }
    for (let attempt = 0; attempt < (createdByApp ? 4 : 1); attempt++) {
        if (attempt) await delay(500 * attempt);
        if (createdByApp) current = await owner(request, type, token);
        if (current !== ownerId) continue;
        const roles = await list();
        if (roles.some(m => isApp(m.member_id) && m.perm === 'edit') &&
            roles.some(m => m.member_id === ownerId && m.perm === 'full_access')) return;
    }
    if (current !== ownerId) throw new ReportError('飞书文档所有者不一致，已暂停同步。');
    throw new ReportError('飞书文档已转交，请核对本人管理权限和应用编辑权限。');
}

async function queryTabs(request, token, book) {
    const { data } = await request('/sheets/v3/spreadsheets/' + token + '/sheets/query');
    const tabs = data?.sheets;
    if (!Array.isArray(tabs) || !tabs.length || tabs.length !== book.SheetNames.length) throw new SheetMismatch(layoutError);
    tabs.sort((a, b) => a?.index - b?.index);
    const seen = new Set();
    for (const [index, tab] of tabs.entries()) {
        if (tab?.index !== index || tab.title !== book.SheetNames[index] || typeof tab.sheet_id !== 'string' ||
            !id.test(tab.sheet_id) || seen.has(tab.sheet_id)) throw new SheetMismatch(layoutError);
        seen.add(tab.sheet_id);
    }
    return tabs;
}

async function registeredTabs(request, { sheetToken, tabIds }, book) {
    const tabs = await queryTabs(request, sheetToken, book);
    if (!isDeepStrictEqual(tabs.map(tab => tab.sheet_id), tabIds)) throw new ReportError(bindingError);
    return tabs;
}

async function resolveImport({ table, space, sheet, saveSheet, roster, signal }, pending, book) {
    const { request, sign } = table;
    if (!verifyPending(sign, pending) || pending.key !== sheet.key || pending.ownerId !== sheet.ownerId ||
        pending.folderToken !== sheet.workspace.folderToken || pending.previousToken !== sheet.sheetToken ||
        pending.previousUrl !== sheet.url || pending.hash !== roster.hash) {
        throw new ReportError('飞书导入记录与排班绑定或原件不符，请核对后重试。');
    }
    if (pending.creating) throw new ReportError(uncertain);
    if (!pending.ticket || !id.test(pending.ticket)) throw new ReportError('飞书导入记录无效。');
    for (let i = 0; !pending.sheetToken && i < 35; i++) {
        if (i) await delay(1200, undefined, { signal });
        const task = (await request(importTasks + '/' + pending.ticket)).data?.result;
        if ([1, 2].includes(task?.job_status)) continue;
        if (task?.job_status !== 0 || !validSheetUrl(task.url, task.token)) {
            if (task?.job_status > 2) await saveSheet({ ...sheet, pending: undefined });
            throw new ReportError('飞书导入失败，请检查排班原件后重试。');
        }
        await space.assertFile('sheet', task.token);
        await assertAppOwned(request, 'sheet', task.token, sheet);
        const tabIds = (await queryTabs(request, task.token, book)).map(tab => tab.sheet_id);
        pending = sealPending(sign, { ...pending, sheetToken: task.token, url: task.url, tabIds });
        await saveSheet({ ...sheet, pending });
    }
    if (!validSheetUrl(pending.url, pending.sheetToken)) throw new ReportError('飞书仍在导入，请稍后重试。');
    return pending;
}

async function importSheet(options, pending, book) {
    const { table, space, sheet, saveSheet, roster, progress } = options;
    const { request, sign } = table;
    if (!pending) {
        progress('正在导入原版电子表格');
        await space.beforeImport(sheet.sheetToken);
        const file = await table.upload(roster.bytes, true);
        const folderToken = sheet.workspace.folderToken;
        const context = { hash: roster.hash, key: sheet.key, folderToken, ownerId: sheet.ownerId,
            previousToken: sheet.sheetToken, previousUrl: sheet.url };
        // 导入接口没有幂等键，失去响应时要保留提交记录，不能按新任务重试。
        await saveSheet({ ...sheet, pending: sealPending(sign, { ...context, creating: true }) });
        if (options.signal.aborted) {
            await saveSheet({ ...sheet, pending: undefined });
            options.signal.throwIfAborted();
        }
        let ticket;
        try {
            const { data } = await request(importTasks, { file_extension: 'xlsx', type: 'sheet', file_name: '直播间排班表',
                file_token: file, point: { mount_type: 1, mount_key: folderToken } }, false, 'POST', true);
            ticket = data?.ticket;
        } catch (error) {
            if (!error.rejectedByService) throw new ReportError(uncertain);
            await saveSheet({ ...sheet, pending: undefined });
            throw error;
        }
        if (typeof ticket !== 'string' || !id.test(ticket)) throw new ReportError(uncertain);
        pending = sealPending(sign, { ...context, ticket });
        await saveSheet({ ...sheet, pending });
        pending = await resolveImport(options, pending, book);
    }
    progress(sheet.workspace.personalRoot ? '正在核对电子表格' : '正在转交电子表格');
    await space.assertFile('sheet', pending.sheetToken);
    if (sheet.pending?.sheetToken) await registeredTabs(request, pending, book);
    await transferCreatedDocument(request, 'sheet', pending.sheetToken, sheet, true);
    const { sheetToken, url, hash, tabIds } = pending;
    await space.saveSheet({ sheetToken, url, hash, tabIds });
    return { ...sheet, pending: undefined, sheetToken, url, hash, tabIds };
}

// 同一版式的人员、时间等变化可直接更新。飞书无法通过写值接口重建 Excel 字体、合并和冻结。
async function layout(bytes, richCells) {
    const ExcelJS = require('exceljs/dist/exceljs.min.js');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);
    const hash = createHash('sha256');
    const add = item => hash.update(JSON.stringify(item));
    for (const tab of book.worksheets) {
        add([tab.name, tab.model.merges.sort(), (tab.views || []).map(v => [v.state, v.xSplit, v.ySplit]),
            tab.columns.map(c => [c.width, c.hidden]), tab.properties.defaultRowHeight]);
        tab.eachRow({ includeEmpty: true }, row => {
            add([row.number, row.height, row.hidden]);
            row.eachCell({ includeEmpty: true }, cell => {
                const runs = cell.value?.richText;
                if (runs) richCells?.set(tab.name + '!' + cell.address, runs);
                if (Object.keys(cell.style).length || runs) add([cell.address, cell.style, runs?.map(run => run.font)]);
            });
        });
    }
    return hash.digest('hex');
}

function sameValue(cell, value) {
    if (Array.isArray(value)) value = value.map(run => run.text || '').join('');
    const source = cell?.v;
    if (source === value || (typeof source === 'number' && typeof value === 'number' && Math.abs(source - value) < 1e-7)) return true;
    if (cell?.r && typeof source === 'string' && source.replaceAll('\r', '\n') === value) return true;
    const normalize = v => String(v ?? '').replace(/\r\n?/g, '\n');
    return normalize(source) === normalize(value);
}

async function verifyLayout(request, target, book, beforeRepair, tabs) {
    const { utils } = require('xlsx-js-style/dist/xlsx.bundle.js');
    const api = '/sheets/v2/spreadsheets/' + target.sheetToken;
    tabs ??= await registeredTabs(request, target, book);
    let changed = false;
    const ids = new Map();
    for (const [index, name] of book.SheetNames.entries()) {
        const tab = tabs[index];
        const sheetId = tab.sheet_id;
        ids.set(name, sheetId);
        const sheet = book.Sheets[name];
        const expected = new Set((sheet['!merges'] || []).map(m => utils.encode_range(m)));
        for (const m of tab.merges || []) {
            const range = utils.encode_range({ s: { r: m.start_row_index || 0, c: m.start_column_index || 0 },
                e: { r: m.end_row_index, c: m.end_column_index } });
            if (!expected.delete(range)) throw new SheetMismatch(layoutError);
        }
        if (!expected.size) continue;
        if (!beforeRepair) throw new SheetMismatch(layoutError);
        // 导入时可能裁掉超出有效数据区的空白合并列，只在新表上补齐空白区域。
        const columns = tab.grid_properties.column_count;
        const end = utils.decode_range(sheet['!ref']).e;
        const ranges = [...expected].map(value => utils.decode_range(value));
        if (ranges.some(range => range.e.c <= end.c || range.e.r > end.r)) throw new ReportError(layoutError);
        const length = Math.max(...ranges.map(range => range.e.c + 1)) - columns;
        if (length > 0) {
            await beforeRepair();
            await request(api + '/dimension_range', { dimension: { sheetId, majorDimension: 'COLUMNS', length } });
        }
        for (const range of expected) {
            const where = sheetId + '!' + range;
            const cells = (await request(api + '/values/' + where + '?valueRenderOption=UnformattedValue')).data?.valueRange?.values;
            if (!cells || cells.flat().slice(1).some(v => v != null && v !== '')) throw new ReportError(layoutError);
            await beforeRepair();
            await request(api + '/merge_cells', { range: where, mergeType: 'MERGE_ALL' });
        }
        changed = true;
    }
    return changed ? verifyLayout(request, target, book, false) : Object.fromEntries(ids);
}

function cellValue(cell, runs) {
    if (cell?.f) return { type: 'formula', text: '=' + cell.f };
    if (!runs) return cell?.v ?? '';
    return runs.map(({ text, font = {} }) => {
        const segmentStyle = { bold: !!font.bold, italic: !!font.italic, strikeThrough: !!font.strike, underline: !!font.underline };
        if (font.size) segmentStyle.fontSize = Math.min(36, Math.max(9, Math.round(font.size)));
        if (font.color?.argb) segmentStyle.foreColor = '#' + font.color.argb.slice(-6);
        return { type: 'text', text, segmentStyle };
    });
}

async function updateValues({ request, api, sheetId, source, previous, canUpdate, beforeWrite, name, richCells, grid }) {
    const { utils } = require('xlsx-js-style/dist/xlsx.bundle.js');
    if (!source['!ref'] && !grid) return;
    const bounds = utils.decode_range(source['!ref'] || 'A1');
    if (grid) {
        // 复用前需排除原件范围以外的手工数据，包括空白工作表上的内容。
        bounds.e.r = Math.max(bounds.e.r, (grid.row_count || 1) - 1);
        bounds.e.c = Math.max(bounds.e.c, (grid.column_count || 1) - 1);
    }
    if (previous?.['!ref']) {
        const old = utils.decode_range(previous['!ref']);
        bounds.e.r = Math.max(bounds.e.r, old.e.r);
        bounds.e.c = Math.max(bounds.e.c, old.e.c);
    }
    const last = utils.encode_cell(bounds.e);
    if (bounds.e.r >= 5000 || bounds.e.c >= 100) throw new ReportError('排班工作表超过 5000 行或 100 列，请检查原件。');
    const read = async () => {
        const { data } = await request(api + '/values/' + sheetId + '!A1:' + last + '?valueRenderOption=UnformattedValue');
        if (!Array.isArray(data?.valueRange?.values)) throw new ReportError(mismatch);
        return data.valueRange.values;
    };
    const scan = (values, allowWrite) => {
        const changes = [];
        for (let r = 0; r <= bounds.e.r; r++) {
            for (let c = 0; c <= bounds.e.c; c++) {
                const address = utils.encode_cell({ r, c });
                const cell = source[address], before = previous?.[address];
                const value = values[r]?.[c];
                if (sameValue(cell, value) && (!allowWrite || cell?.f === before?.f)) continue;
                if (!allowWrite || !sameValue(before, value)) throw new SheetMismatch(mismatch);
                const next = cellValue(cell, richCells.get(name + '!' + address));
                changes.push({ range: sheetId + '!' + address + ':' + address, values: [[next]] });
            }
        }
        return changes;
    };
    const changes = scan(await read(), canUpdate);
    for (let i = 0; i < changes.length; i += 100) {
        await beforeWrite();
        await request(api + '/values_batch_update', { valueRanges: changes.slice(i, i + 100) });
    }
    if (changes.length) scan(await read(), false);
}

async function registerDiscovered({ table, space, sheet, roster, previous, previousHash }, { sheetToken, url }, book, read) {
    if (!sheet.workspace?.personalRoot) throw new ReportError(bindingError);
    const { request } = table;
    const api = '/sheets/v2/spreadsheets/' + sheetToken;
    const check = async source => {
        const tabs = await queryTabs(request, sheetToken, source);
        const tabIds = tabs.map(tab => tab.sheet_id);
        if (sheet.tabIds && !isDeepStrictEqual(sheet.tabIds, tabIds)) throw new ReportError(bindingError);
        await verifyLayout(request, { sheetToken }, source, false, tabs);
        for (const tab of tabs) {
            await updateValues({ request, api, sheetId: tab.sheet_id, source: source.Sheets[tab.title],
                grid: tab.grid_properties || {}, canUpdate: false });
        }
        return tabIds;
    };
    let hash = roster.hash, tabIds;
    try {
        tabIds = await check(book);
    } catch (error) {
        if (!(error instanceof SheetMismatch) || !previous || previousHash === roster.hash) throw error;
        tabIds = await check(read(previous));
        hash = previousHash;
    }
    await assertAppOwned(request, 'sheet', sheetToken, sheet);
    const record = { sheetToken, url, hash, tabIds };
    await space.saveSheet(record);
    return record;
}

async function syncSheet(options) {
    const { table, space, roster, previous, previousHash, previousUrl, progress } = options;
    let { sheet } = options;
    const { request } = table;
    const read = bytes => require('xlsx-js-style/dist/xlsx.bundle.js').read(bytes, {
        type: 'buffer', cellHTML: false, cellFormula: true, cellText: false
    });
    const book = read(roster.bytes);
    const pending = sheet.pending && await resolveImport(options, sheet.pending, book);
    let saved = await space.getSheet(pending?.sheetToken, previousUrl);
    if (saved?.discovered && (!sheet.workspace?.personalRoot || pending)) throw new ReportError(bindingError);
    const registered = pending && saved?.sheetToken === pending.sheetToken;
    if (registered) {
        if (saved.url !== pending.url || saved.hash !== pending.hash ||
            !isDeepStrictEqual(saved.tabIds, pending.tabIds)) throw new ReportError(bindingError);
    } else if (sheet.sheetToken || sheet.url || sheet.hash || pending) {
        if (saved?.sheetToken !== sheet.sheetToken || saved?.url !== sheet.url) throw new ReportError(bindingError);
    }
    // 原件行只用于核对已登记表的最新版本，不能单凭其中的链接选择写入目标。
    const expectedUrl = pending ? sheet.url : saved?.url;
    const interrupted = !pending && !sheet.sheetToken && saved?.hash === roster.hash && previous &&
        previousUrl !== expectedUrl && await space.isPreviousSheet(previousUrl);
    if (previous && !interrupted && (!previousUrl || (previousUrl !== expectedUrl &&
        !(registered && previousUrl === pending.url && previousHash === pending.hash)))) {
        throw new ReportError('排班原件链接与登记的电子表格不一致，已暂停同步。');
    }
    if (!pending && saved) {
        if (!validSheetUrl(saved.url, saved.sheetToken)) throw new ReportError(bindingError);
        await transferCreatedDocument(request, 'sheet', saved.sheetToken, sheet);
        if (saved.discovered) {
            saved = await registerDiscovered(options, saved, book, read);
            sheet = { ...sheet, ...saved };
        } else {
            sheet = { ...sheet, ...saved, hash: interrupted ? saved.hash : previousHash || saved.hash };
        }
    }
    const different = sheet.hash !== roster.hash;
    if (sheet.sheetToken && different && !sheet.pending && !previous) throw new ReportError('缺少上次同步的原件，请核对电子表格绑定。');
    const richCells = new Map();
    const create = pending || !sheet.sheetToken || (different && await layout(previous) !== await layout(roster.bytes, richCells));
    if (create) {
        if (!pending && saved) await registeredTabs(request, saved, read(previous));
        await options.stageSheet?.();
        sheet = await importSheet({ ...options, sheet }, pending, book);
    }
    const before = !create && different && read(previous);
    const beforeWrite = async () => {
        await options.stageSheet?.();
        await space.beforeWrite('sheet', sheet.sheetToken);
    };
    const sheetIds = await verifyLayout(request, sheet, book, create && beforeWrite);
    const api = '/sheets/v2/spreadsheets/' + sheet.sheetToken;
    for (const [index, name] of book.SheetNames.entries()) {
        progress('正在核对原版电子表格 ' + (index + 1) + '/' + book.SheetNames.length);
        await updateValues({ request, api, name, richCells, sheetId: sheetIds[name], source: book.Sheets[name],
            previous: before?.Sheets?.[name], canUpdate: Boolean(before), beforeWrite });
    }
    const native = { sheetUrl: sheet.url, sheetIds, sheets: book.SheetNames.length };
    const binding = create || !options.sheet.sheetToken || options.sheet.hash !== roster.hash ? { ...sheet, hash: roster.hash } : null;
    return { native, binding };
}

module.exports = { syncSheet, assertAppOwned, transferCreatedDocument, validSheetUrl };
