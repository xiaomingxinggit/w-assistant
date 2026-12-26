const { randomUUID, createHash, createHmac } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { ReportError } = require('./qianchuan-browser/network');
const { filename, inspectWorkbook } = require('./dingtalk-roster');
const { rosterRecords, shiftPrefix } = require('./feishu-roster');
const { syncSheet, transferCreatedDocument } = require('./feishu-sheet');
const { openWorkspace } = require('./feishu-workspace');
const { refreshDrive } = require('./feishu-registration');

const apiRoot = 'https://open.feishu.cn/open-apis';
const fields = { 人员: 1, 岗位: 3, 日期: 5, 附件: 17, 店铺: 1, 时段: 1, 工时: 2, 工作表: 1, 单元格: 1, 原始排班: 1, 同步标识: 1 };
const properties = {
    岗位: { options: ['主播', '中控', '场控', '原件'].map(name => ({ name })) },
    日期: { date_formatter: 'yyyy/MM/dd' },
    工时: { formatter: '0.00' }
};
const rosterTable = {
    name: '直播间排班表', default_view_name: '全部排班',
    fields: Object.entries(fields).map(([field_name, type]) => ({ field_name, type, property: properties[field_name] }))
};
const filePrefix = 'wa:file:';
const identifier = /^[a-zA-Z0-9_-]{1,256}$/;
const invalidResponse = '飞书返回数据不完整，请重试。';
const permissionErrors = [99991672, 99991676, 1254302, 1254304, 1254701, 91403];
const authErrors = [20002, 20048, 99991663, 99991668];
const throttled = [99991400, 1254290, 1254291];
// 飞书可能以 HTTP 200 返回 RPC 或序列化错误，不能据此认定建表没有发生。
const rejectedCodes = new Set([...permissionErrors, ...authErrors, ...throttled,
    1254000, 1254001, 1254010, 1254031, 1254102, 1254702, 1254800]);

function serviceError(status, code) {
    if (status === 403 || permissionErrors.includes(code)) {
        return '飞书权限不足，请检查电子表格、云文档、多维表格和附件的授权。';
    }
    if (status === 401 || authErrors.includes(code)) return '飞书认证失败，请检查应用凭证。';
    if (code === 1254103) return '飞书子表已达记录上限，请扩容后重试。';
    if (status === 429 || throttled.includes(code)) return '飞书请求频繁，请稍后重试。';
    return '飞书同步失败，请重试' + (Number.isSafeInteger(code) ? '（错误码 ' + code + '）' : '') + '。';
}

function client(token, fetchImpl, signal) {
    async function request(path, body, binary = false, method = body ? 'POST' : 'GET', keepResponse = false) {
        const headers = token ? { Authorization: 'Bearer ' + token } : {};
        if (body && !(body instanceof FormData)) {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(body);
        }
        for (let attempt = 0; ; attempt++) {
            signal.throwIfAborted();
            const timeout = AbortSignal.timeout(45000);
            try {
                const response = await fetchImpl(apiRoot + path, {
                    method, headers, body, redirect: 'error',
                    signal: keepResponse ? timeout : AbortSignal.any([timeout, signal])
                });
                if (binary && response.ok) return Buffer.from(await response.arrayBuffer());
                const result = await response.json().catch(() => null);
                if (!keepResponse) signal.throwIfAborted();
                if (response.ok && result?.code === 0) return result;
                if (attempt < 2 && (response.status === 429 || throttled.includes(result?.code))) {
                    await delay(1000 * (attempt + 1), undefined, { signal });
                    continue;
                }
                const error = new ReportError(serviceError(response.status, result?.code));
                error.permissionDenied = response.status === 403 || permissionErrors.includes(result?.code);
                error.rejectedByService = response.status < 500 &&
                    ([401, 403, 429].includes(response.status) || rejectedCodes.has(result?.code));
                throw error;
            } catch (error) {
                signal.throwIfAborted();
                if (error instanceof ReportError) throw error;
                if (timeout.aborted) throw new ReportError('飞书请求超时，请重试。');
                throw new ReportError('无法连接飞书，请检查网络后重试。');
            }
        }
    }

    async function list(path, progress) {
        const items = [], seen = new Set();
        let cursor = '';
        for (;;) {
            const query = '?page_size=' + (path.endsWith('/tables') ? 100 : 500) + (cursor ? '&page_token=' + encodeURIComponent(cursor) : '');
            const { data } = await request(path + query);
            if (!cursor && data?.items == null && data?.total === 0 && data.has_more === false) return [];
            if (!Array.isArray(data?.items) || typeof data.has_more !== 'boolean') throw new ReportError(invalidResponse);
            items.push(...data.items);
            progress?.(items.length, data.total);
            if (!data.has_more) {
                if (Number.isInteger(data.total) && items.length !== data.total) throw new ReportError('飞书分页记录数量变化，请重试。');
                return items;
            }
            cursor = data.page_token;
            if (!cursor || seen.has(cursor) || !data.items.length) throw new ReportError('飞书分页异常，请重试。');
            seen.add(cursor);
        }
    }

    return { request, list };
}

async function connectFeishu({ appId, appSecret }, fetchImpl = globalThis.fetch, signal = new AbortController().signal, settings, binding) {
    if (!appId || !appSecret) throw new ReportError('请先配置飞书应用凭证。');
    const auth = await client(null, fetchImpl, signal).request('/auth/v3/tenant_access_token/internal', { app_id: appId, app_secret: appSecret });
    const token = auth.tenant_access_token;
    if (typeof token !== 'string' || !token) throw new ReportError('飞书认证失败，请检查应用凭证。');
    const sign = text => createHmac('sha256', appSecret).update(text).digest('hex');
    const registry = { ...client(token, fetchImpl, signal), sign };
    async function personalDrive(accessToken, ownerId) {
        const user = client(accessToken, fetchImpl, signal);
        const identity = await user.request('/authen/v1/user_info');
        if (!ownerId || identity.data?.open_id !== ownerId) throw new ReportError('云盘授权人与应用所有者不一致，请使用同一飞书账号。');
        const personalRoot = (await user.request('/drive/explorer/v2/root_folder/meta')).data?.token;
        if (typeof personalRoot !== 'string' || !identifier.test(personalRoot)) throw new ReportError('无法核对飞书个人云盘。');
        return { ...user, sign, registry, personalRoot, ownerId };
    }
    if (!binding?.workspace?.personalRoot) return { ...registry, personalDrive };
    const expired = '个人云盘授权已失效，请在飞书设置解除本机绑定后重新扫码，选择原应用。';
    const accessToken = await settings.driveAccess({
        appId, ownerId: binding.ownerId, signal,
        refresh: refreshToken => refreshDrive({ appId, appSecret, refreshToken, fetchImpl, signal })
    }).catch(error => {
        signal.throwIfAborted();
        if (['expired_token', 'invalid_grant', 'access_denied', 'invalid_scope'].includes(error?.code)) {
            throw new ReportError(expired);
        }
        throw new ReportError('暂时无法读取或刷新飞书授权，请稍后重试。');
    });
    if (!accessToken) throw new ReportError(expired);
    return personalDrive(accessToken, binding.ownerId);
}

async function writeRecords(request, table, action, records, progress) {
    for (let i = 0; i < records.length; i += 500) {
        const batch = records.slice(i, i + 500);
        const query = action === 'create' ? '?client_token=' + randomUUID() : '';
        const { data } = await request(table + '/records/batch_' + action + query, { records: batch });
        if (data?.records?.length !== batch.length || (action === 'delete' &&
            data.records.some(row => !row.deleted || !batch.includes(row.record_id)))) {
            throw new ReportError(invalidResponse);
        }
        progress?.(i + batch.length, records.length);
    }
}

function verifyRosterFields(columns) {
    for (const [name, type] of Object.entries(fields)) {
        if (!columns.some(f => f.field_name === name && f.type === type)) throw new ReportError('请检查飞书排班表的「' + name + '」字段。');
    }
}

async function openTable(config, fetchImpl, signal, binding, settings) {
    const { appId, appSecret, appToken, tableId } = config;
    if (!appId || !appSecret || !appToken || !tableId || !identifier.test(appToken) || !identifier.test(tableId)) {
        throw new ReportError('请在飞书设置中配置应用和排班多维表格。');
    }
    const base = '/bitable/v1/apps/' + appToken;
    const table = base + '/tables/' + tableId;
    const key = createHash('sha256').update([appId, appToken, tableId].join('/')).digest('hex');
    if (binding?.version !== 2 || binding.appId !== appId || binding.baseToken !== appToken || binding.key !== key ||
        !binding.workspace?.folderToken) throw new ReportError('排班多维表格绑定已变化。');
    const api = await connectFeishu(config, fetchImpl, signal, settings, binding);
    const { request, list, sign } = api;
    const space = await openWorkspace(api, binding);
    const registered = await space.getRoster();
    if (registered?.appToken !== appToken || registered.tableId !== tableId) {
        throw new ReportError('排班多维表格或子表与云端登记不一致，已暂停同步。');
    }
    await transferCreatedDocument(request, 'bitable', appToken, binding);
    const meta = await request(base);
    if (meta.data?.app?.app_token !== appToken || !(await list(base + '/tables')).some(t => t.table_id === tableId)) {
        throw new ReportError('找不到已绑定的排班多维表格或子表，请检查飞书设置。');
    }
    verifyRosterFields(await list(table + '/fields'));
    async function post(path, body) {
        await space.beforeWrite('bitable', appToken);
        return request(path, body);
    }
    return {
        request, sign, space,
        records: progress => list(table + '/records', progress),
        write: (action, records, progress) => writeRecords(post, table, action, records, progress),
        async upload(bytes, importSheet = false) {
            const form = new FormData();
            form.set('file_name', filename);
            form.set('parent_type', importSheet ? 'ccm_import_open' : 'bitable_file');
            if (importSheet) form.set('extra', JSON.stringify({ obj_type: 'sheet', file_extension: 'xlsx' }));
            else form.set('parent_node', appToken);
            form.set('size', String(bytes.length));
            form.set('file', new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
            const { data } = await post('/drive/v1/medias/upload_all', form);
            if (!data?.file_token || !identifier.test(data.file_token)) throw new ReportError('飞书未返回附件标识。');
            return data.file_token;
        },
        async download(token, hash) {
            if (!token || !identifier.test(token)) throw new ReportError('飞书原件缺少附件标识。');
            const downloaded = await request('/drive/v1/medias/' + token + '/download', undefined, true);
            if (createHash('sha256').update(downloaded).digest('hex') !== hash) {
                throw new ReportError('飞书附件与钉钉原件不一致，请重试。');
            }
            return downloaded;
        }
    };
}

function indexRecords(records) {
    let file;
    const shifts = new Map();
    for (const row of records) {
        const key = row.fields?.同步标识;
        if (typeof key !== 'string') continue;
        if (key.startsWith(filePrefix)) {
            if (file || !/^wa:file:[0-9a-f]{64}$/.test(key)) throw new ReportError('飞书原件标识冲突，请检查排班表。');
            file = row;
        } else if (key.startsWith(shiftPrefix)) {
            if (shifts.has(key) || !/^wa:shift:.+![A-Z]+\d+#[1-9]\d*$/.test(key)) {
                throw new ReportError('飞书班次标识冲突，请检查排班表。');
            }
            shifts.set(key, row);
        }
    }
    return { shifts, file };
}

function matches(row, expected) {
    return row && Object.entries(expected).every(([key, value]) => {
        const stored = row.fields[key];
        if (typeof value === 'number') return Number(stored) === value;
        return (stored ?? null) === value;
    });
}

async function syncFeishuRoster({ config, settings, roster, binding, sheet, saveSheet, stageSheet, signal = new AbortController().signal,
    fetchImpl = globalThis.fetch, progress = () => {} }) {
    signal.throwIfAborted();
    if (!roster || createHash('sha256').update(roster.bytes).digest('hex') !== roster.hash) throw new ReportError('本地排班表校验失败，请重新下载。');
    if (roster.bytes.length > 20 * 1024 * 1024) throw new ReportError('排班附件超过 20 MB，无法直接上传飞书。');
    progress('正在解析排班表');
    const rows = rosterRecords(roster.bytes);
    if (!rows.length) throw new ReportError('没有识别到可同步的班次。');
    const sheets = new Set(rows.map(row => row.工作表));
    const keys = new Set(rows.map(row => row.同步标识));
    const meter = label => (done, total) => progress(label + ' ' + done + (total ? '/' + total : ''));
    progress('正在连接飞书');
    const table = await openTable(config, fetchImpl, signal, sheet ?? binding, settings);
    const { file, shifts } = indexRecords(await table.records(meter('正在读取班次')));
    const add = [], update = [], remove = [];
    for (const [key, record] of shifts) {
        if (keys.has(key)) continue;
        if (!sheets.has(record.fields.工作表)) throw new ReportError('新排班缺少已同步的工作表，已保留飞书数据。');
        if (Object.keys(record.fields).some(name => !Object.hasOwn(fields, name)) || record.fields.附件?.length) {
            throw new ReportError('待移除班次包含手工补充内容，已保留飞书数据。');
        }
        remove.push(record);
    }
    for (const fields of rows) {
        const existing = shifts.get(fields.同步标识);
        if (!existing) add.push({ fields });
        else if (!matches(existing, fields)) update.push({ record_id: existing.record_id, fields });
    }
    const fileKey = filePrefix + roster.hash;
    const existing = file?.fields.附件;
    if (existing?.length > 1) throw new ReportError('原件记录有多份附件，请检查后重试。');
    if (sheet && file && (!matches(file, { 人员: filename, 岗位: '原件' }) || !existing?.[0]?.file_token)) {
        throw new ReportError('排班原件行或附件缺失，请核对多维表格。');
    }
    const replaceFile = file?.fields.同步标识 !== fileKey || !existing?.length;
    const previousHash = file?.fields.同步标识.slice(filePrefix.length);
    let previous;
    if (existing?.length && (sheet || !replaceFile)) {
        progress('正在核对 Excel 原件');
        previous = await table.download(existing[0].file_token, previousHash);
        if (sheet && previousHash !== roster.hash) {
            const cloud = inspectWorkbook(previous);
            const local = roster.latest ? roster : inspectWorkbook(roster.bytes);
            if (local.latest < cloud.latest || (local.latest === cloud.latest && Number.isFinite(cloud.modifiedAt) &&
                Number.isFinite(local.modifiedAt) && local.modifiedAt < cloud.modifiedAt)) {
                throw new ReportError('本地排班早于飞书原件，已保留飞书数据。');
            }
        }
    }
    const result = sheet && await syncSheet({ table, space: table.space, roster, previous, previousHash,
        previousUrl: file?.fields.原始排班, sheet, saveSheet, stageSheet, signal, progress });
    const native = result?.native;
    await table.write('create', add, meter('正在新增班次'));
    await table.write('update', update, meter('正在更新班次'));
    const verifyShifts = saved => {
        if (rows.some(row => !matches(saved.shifts.get(row.同步标识), row))) throw new ReportError('飞书班次核对失败，请重试。');
        for (const old of remove) {
            if (!isDeepStrictEqual(saved.shifts.get(old.fields.同步标识), old)) {
                throw new ReportError('待移除班次在同步期间发生变更，已保留飞书数据。');
            }
        }
    };
    if (add.length || update.length) verifyShifts(indexRecords(await table.records(meter('正在核对班次'))));
    const link = native ? { 原始排班: native.sheetUrl } : {};
    const linkChanged = native && file?.fields.原始排班 !== native.sheetUrl;
    let token = existing?.[0]?.file_token;
    if (replaceFile) {
        progress('正在上传 Excel 原件');
        token = await table.upload(roster.bytes);
        await table.download(token, roster.hash);
        const fields = { 人员: filename, 岗位: '原件', 附件: [{ file_token: token }], 同步标识: fileKey, ...link };
        if (file) await table.write('update', [{ record_id: file.record_id, fields }]);
        else await table.write('create', [{ fields }]);
    } else if (linkChanged) {
        await table.write('update', [{ record_id: file.record_id, fields: link }]);
    }
    if (replaceFile || linkChanged || remove.length) {
        const saved = indexRecords(await table.records(meter('正在核对原件与班次')));
        verifyShifts(saved);
        const attached = saved.file?.fields.附件;
        if (!matches(saved.file, { 人员: filename, 岗位: '原件', 同步标识: fileKey, ...link }) ||
            attached?.length !== 1 || attached[0].file_token !== token || (file && file.record_id !== saved.file.record_id)) {
            throw new ReportError('飞书原件行核对失败，已保留旧班次，请重试。');
        }
    }
    await table.write('delete', remove.map(row => row.record_id), meter('正在移除旧班次'));
    if (result?.binding) await saveSheet(result.binding);
    return { sheets: sheets.size, shifts: rows.length, created: add.length, updated: update.length, removed: remove.length, ...native };
}

module.exports = { syncFeishuRoster, connectFeishu, writeRecords, rosterTable, verifyRosterFields };
