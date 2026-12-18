const path = require('node:path');
const fs = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');
const { ReportError } = require('../qianchuan-browser/network');
const { shops } = require('../qianchuan-browser/shop');
const { connectFeishu, writeRecords } = require('../feishu-base');
const { transferCreatedDocument } = require('../feishu-sheet');
const { sessionMetrics, productMetrics } = require('./report');
const { root, read, save, locked } = require('./store');

const id = value => typeof value === 'string' && /^[\w-]{1,256}$/.test(value);
const text = field_name => ({ field_name, type: 1 });
const number = (field_name, formatter = '0') => ({ field_name, type: 2, property: { formatter } });
const date = (field_name, date_formatter = 'yyyy/MM/dd HH:mm') => ({ field_name, type: 5, property: { date_formatter } });
const common = [text('场次ID'), text('直播间'), date('开播日期', 'yyyy/MM/dd'), date('开播时间'), { field_name: '直播大屏', type: 15 }];
const metrics = group => Object.values(group).map(([name, unit]) => {
    if (unit === 'date') return date(name);
    return number(name, unit === 'ratio' ? '0.00%' : unit === 'price' || name === '平均评论次数(分钟)' ? '0.00' : '0');
});
const schemas = {
    data: {
        name: '直播大屏-数据', default_view_name: '全部场次',
        fields: [text('直播标题'), ...common, date('下播时间'), date('大屏开播时间'), number('直播时长(秒)'), text('活动场次'),
            number('商品数'), number('直播间成交金额', '0.00'), number('直播间成交金额(含异常交易)', '0.00'),
            ...metrics(sessionMetrics), text('同步标识')]
    },
    product: {
        name: '直播大屏-商品', default_view_name: '全部商品',
        fields: [text('商品名称'), text('商品ID'), number('购物车序号'), ...common, ...metrics(productMetrics), text('同步标识')]
    }
};
const bindingPath = (settings, shop) => path.join(root(settings), shop + '.json');

function baseUrl(url, token) {
    if (!URL.canParse(url) || !id(token)) return null;
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.feishu.cn') || parsed.port ||
        parsed.username || parsed.password || parsed.pathname.replace(/\/$/, '') !== '/base/' + token) return null;
    return parsed.origin + '/base/' + token;
}

function links(binding) {
    const url = baseUrl(binding?.url, binding?.appToken);
    if (!url || !id(binding?.tables?.data) || !id(binding.tables.product)) return null;
    return { url, dataUrl: url + '?table=' + binding.tables.data, productUrl: url + '?table=' + binding.tables.product };
}

async function receiver(settings, appId) {
    const sheet = await read(path.join(settings.directory, 'feishu-roster-sheet.json'));
    if (!appId || sheet?.appId !== appId || !/^ou_[\w-]{10,}$/.test(sheet.ownerId)) {
        throw new ReportError('请先核对飞书应用和排班表的个人接收账号。');
    }
    return { appId, ownerId: sheet.ownerId };
}

async function openBase({ settings, shop, config, request, list, progress, signal }) {
    const owner = await receiver(settings, config.appId);
    const file = bindingPath(settings, shop);
    const name = shop + '-直播大屏';
    let binding = await read(file);
    if (binding?.creating) throw new ReportError('上次飞书建表结果不确定，请先核对应用云盘和本机绑定，避免重复创建。');
    if (!binding) {
        progress('正在创建飞书多维表格');
        signal.throwIfAborted();
        // 建表接口没有幂等键，发出后要先保存返回的标识，避免中途停止后重复建表。
        await save(file, { ...owner, shop, creating: true });
        let app;
        try {
            if (signal.aborted) {
                await fs.rm(file, { force: true });
                signal.throwIfAborted();
            }
            app = (await request('/bitable/v1/apps', { name, time_zone: 'Asia/Shanghai' }, false, 'POST', true)).data?.app;
        } catch (error) {
            if (error.rejectedByService) await fs.rm(file, { force: true });
            throw error;
        }
        if (!id(app?.app_token)) throw new ReportError('飞书没有返回直播大屏表格标识。');
        binding = { ...owner, shop, appToken: app.app_token, url: app.url, defaultTableId: app.default_table_id, tables: {} };
        await save(file, binding);
    }
    if (binding.appId !== owner.appId || binding.ownerId !== owner.ownerId || binding.shop !== shop ||
        !baseUrl(binding.url, binding.appToken) || !binding.tables) throw new ReportError('请核对直播大屏飞书绑定和接收人。');
    const base = '/bitable/v1/apps/' + binding.appToken;
    const meta = (await request(base)).data?.app;
    if (meta?.app_token !== binding.appToken) {
        throw new ReportError('飞书直播大屏文件与原绑定不一致。');
    }
    const tables = await list(base + '/tables');
    const paths = {};
    for (const [key, table] of Object.entries(schemas)) {
        progress('正在核对' + table.name + '字段');
        let tableId = binding.tables[key];
        if (tableId && !tables.some(t => t.table_id === tableId)) {
            throw new ReportError('飞书子表「' + table.name + '」不存在，请检查。');
        }
        if (!tableId) {
            const existing = tables.filter(t => t.name === table.name);
            if (existing.length > 1 || binding.ready) throw new ReportError('飞书子表绑定异常，请检查。');
            tableId = existing[0]?.table_id || (await request(base + '/tables', { table })).data?.table_id;
            if (!id(tableId)) throw new ReportError('飞书没有返回子表标识。');
            binding.tables[key] = tableId;
            await save(file, binding);
        }
        if (!id(tableId)) throw new ReportError('飞书子表标识异常。');
        paths[key] = base + '/tables/' + tableId;
        const fields = await list(paths[key] + '/fields');
        for (const field of table.fields) {
            if (!fields.some(f => f.field_name === field.field_name && f.type === field.type)) {
                throw new ReportError('请核对「' + table.name + '」中的「' + field.field_name + '」字段。');
            }
        }
    }
    const placeholder = binding.defaultTableId;
    if (!binding.ready && id(placeholder) && !Object.values(binding.tables).includes(placeholder) &&
        tables.some(t => t.table_id === placeholder)) {
        const target = base + '/tables/' + placeholder;
        const blank = await list(target + '/records');
        if (blank.every(row => row.fields && Object.values(row.fields).every(v => v == null || v === ''))) {
            await request(target, undefined, false, 'DELETE');
        }
    }
    progress('正在核对个人所有权和应用编辑权限');
    await transferCreatedDocument(request, 'bitable', binding.appToken, owner, !binding.ready);
    if (!binding.ready) await save(file, { ...binding, ready: true });
    return { paths, ...links(binding) };
}

function equivalent(expected, actual) {
    if (expected == null) return actual == null || actual === '';
    if (typeof expected === 'object') return expected.link === actual?.link && expected.text === actual?.text;
    if (typeof expected === 'number') {
        return actual != null && actual !== '' && Math.abs(expected - Number(actual)) <= Math.max(1e-10, Math.abs(expected) * Number.EPSILON * 5);
    }
    return expected === actual;
}

function difference(existing, expected, sessions) {
    const map = new Map(), create = [], update = [];
    for (const row of existing) {
        const key = row.fields?.同步标识;
        if (!key) continue;
        if (!expected.has(key)) {
            const room = /^wa:item:(\d+):/.exec(key)?.[1];
            if (room && sessions.has('wa:live:' + room)) {
                throw new ReportError('该场飞书商品与罗盘不一致，已保留多余记录和备注，请核对。');
            }
            continue;
        }
        if (map.has(key)) throw new ReportError('飞书存在重复同步标识，请先核对记录。');
        map.set(key, row);
    }
    for (const [key, fields] of expected) {
        const row = map.get(key);
        if (!row) {
            create.push({ fields });
        } else if (row.fields.场次ID !== fields.场次ID || row.fields.直播间 !== fields.直播间 ||
            row.fields.商品ID !== fields.商品ID || !id(row.record_id)) {
            throw new ReportError('飞书中已有记录的场次或商品归属不一致。');
        } else if (Object.keys(fields).some(k => !equivalent(fields[k], row.fields[k]))) {
            update.push({ record_id: row.record_id, fields });
        }
    }
    return { create, update };
}

function recordsFor(shop, rows) {
    const records = { data: new Map(), product: new Map() };
    const add = (key, fields, expected) => {
        if (!fields || fields.直播间 !== shop || fields.同步标识 !== expected || records[key].has(expected) ||
            !schemas[key].fields.every(f => Object.hasOwn(fields, f.field_name)) ||
            Object.keys(fields).length !== schemas[key].fields.length) throw new ReportError('本机直播大屏记录缺失或重复。');
        records[key].set(expected, fields);
    };
    for (const { summary, products } of rows) {
        if (!summary || summary.商品数 !== products?.length) throw new ReportError('直播大屏商品数量不一致。');
        add('data', summary, 'wa:live:' + summary.场次ID);
        for (const item of products) add('product', item, 'wa:item:' + summary.场次ID + ':' + item.商品ID);
    }
    return records;
}

async function syncArchive({ settings, shop, rows, fetchImpl, signal = new AbortController().signal, progress = () => {} }) {
    if (!shops.includes(shop)) throw new ReportError('请选择要同步的直播间。');
    const records = recordsFor(shop, rows);
    return locked(bindingPath(settings, shop) + '.lock', async () => {
        signal.throwIfAborted();
        const config = await settings.connectionConfig({}, signal);
        const { request, list } = await connectFeishu(config, fetchImpl, signal);
        const { paths, ...urls } = await openBase({ settings, shop, config, request, list, progress, signal });
        const counts = { sessions: records.data.size, products: records.product.size, created: 0, updated: 0 };
        const changes = {};
        for (const [key, table] of Object.entries(paths)) {
            progress('正在比对' + schemas[key].name);
            changes[key] = difference(await list(table + '/records'), records[key], records.data);
        }
        for (const [key, table] of Object.entries(paths)) {
            const label = key === 'data' ? '场次' : '商品';
            const { create, update } = changes[key];
            for (const [action, batch] of [['create', create], ['update', update]]) {
                if (!batch.length) continue;
                const display = done => progress('飞书写入' + label + ' ' + done + '/' + batch.length);
                display(0);
                await writeRecords(request, table, action, batch, display);
            }
            counts.created += create.length;
            counts.updated += update.length;
            if (!create.length && !update.length) continue;
            for (let retry = 0; ; retry++) {
                const existing = await list(table + '/records', (done, total) =>
                    progress('回读核对' + label + ' ' + done + '/' + (total ?? records[key].size)));
                const diff = difference(existing, records[key], records.data);
                if (!diff.create.length && !diff.update.length) break;
                if (retry >= 2) throw new ReportError('飞书' + label + '回读核对不一致，请重试。');
                await delay(800 * (retry + 1), undefined, { signal });
            }
        }
        return { ...urls, ...counts };
    });
}

module.exports = { syncArchive, receiver, bindingPath, links };
