const { setTimeout: delay } = require('node:timers/promises');
const { ReportError } = require('../qianchuan-browser/network');
const { pointAt } = require('../automation-pointer');

function productTable() {
    let columns, total, pageSize, number = 0;
    const entries = [], ids = new Set();

    function append(part) {
        const { rows, next } = part;
        if (!number) {
            columns = part.columns;
            pageSize = rows.length;
            total = part.total;
        }
        if (JSON.stringify(columns) !== JSON.stringify(part.columns)) throw new ReportError('商品榜表头发生变化');
        if (part.number !== number + 1 || part.total !== total || !rows.length || rows.length > pageSize ||
            (total !== null && (!Number.isInteger(total) || total < 1 || total > 200))) {
            throw new ReportError('商品榜分页或总数异常');
        }
        const count = entries.length + rows.length;
        const last = total === null ? next === false || count === 200 : count === total;
        if (count > (total ?? 200) || (last ? next === true : next !== true || rows.length !== pageSize)) {
            throw new ReportError('商品榜行数与分页不符，未保存本次结果');
        }
        for (const { rank, values, id } of rows) {
            const position = entries.length + 1;
            // 前三名的奖牌可能没有可读文字，只在首页有第四名作为参照时补齐。
            const medal = position <= 3 && rank === null && rows[3]?.rank === 4;
            if (!medal && rank !== position) throw new ReportError('商品榜排名缺失或不连续');
            if (values.length !== columns.length || !values[0]) throw new ReportError('商品榜信息缺失或列数异常');
            if (id && ids.has(id)) throw new ReportError('商品榜出现重复商品 ID');
            if (id) ids.add(id);
            entries.push({ label: String(position), values, id });
        }
        number++;
        return last;
    }

    function result() {
        const withIds = ids.size === entries.length && !columns.includes('商品ID');
        const insertId = (values, id) => withIds ? [values[0], id, ...values.slice(1)] : values;
        return {
            columns: insertId(columns, '商品ID'),
            rows: entries.map(({ label, values, id }) => ({ label, values: insertId(values, id) }))
        };
    }

    return { append, result };
}

// 只从当前可见的商品排名表提取文字。固定表头可能和表体分属两张 table。
function readVisibleTable(nextSelector) {
    const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
    const find = (root, selector) => [...root.querySelectorAll(selector)].find(visible);
    const clean = el => el.innerText.replace(/\s+/g, ' ').trim();
    const dateTab = [...document.querySelectorAll('.aurora-tabs-tab-active')].find(el =>
        visible(el) && /^(实时|近\d+天)$/.test(clean(el)));
    let range;
    for (let el = dateTab?.parentElement; el && el !== document.body; el = el.parentElement) {
        if (el.querySelector('table')) break;
        const dates = el.innerText.match(/(\d{4}[/-]\d\d[/-]\d\d)\s*[-至~]\s*(\d{4}[/-]\d\d[/-]\d\d)/);
        if (dates) {
            range = dates.slice(1).map(day => day.replaceAll('/', '-'));
            break;
        }
    }
    for (const head of document.querySelectorAll('thead tr')) {
        if (!visible(head)) continue;
        const [rankName, ...columns] = [...head.cells].map(clean);
        if (!/^(排名|名次)$/.test(rankName) || !/^商品(信息|名称)?$/.test(columns[0]) || columns.length < 2) continue;
        const root = head.closest('.aurora-table-wrapper, .ant-table-wrapper') ||
            head.closest('.aurora-table, .ant-table, table');
        if (root.closest('[aria-busy="true"]') || find(root, '.aurora-spin-spinning, .ant-spin-spinning, [aria-busy="true"]')) continue;
        const rows = [];
        for (const tr of root.querySelectorAll('tbody > tr')) {
            if (!visible(tr) || tr.matches('[aria-hidden="true"], .aurora-table-measure-row, .ant-table-measure-row')) continue;
            const [position, info, ...cells] = tr.cells;
            if (!info) return null;
            const badge = position.querySelector('img, svg, [aria-label], [title]');
            const alt = badge?.getAttribute('aria-label') || badge?.getAttribute('alt') || badge?.getAttribute('title');
            const lines = position.innerText.trim().split(/\n+/);
            const medal = alt?.match(/^TOP\s*(\d+)$/i);
            const iconOnly = badge && !position.firstElementChild.innerText?.trim() && lines.length === 1 &&
                !position.firstChild.textContent.trim();
            const label = medal || (!iconOnly && lines[0].trim().match(/^(?:TOP\s*)?(\d+)$/i));
            const rank = label ? Number(label[1]) : null;
            const change = lines.slice(label && !medal ? 1 : 0).join(' ').trim();
            const link = info.querySelector('a[href*="product_id="]');
            const id = tr.dataset.productId || info.dataset.productId || (link && new URL(link.href).searchParams.get('product_id'));
            rows.push({
                rank, id: /^\d+$/.test(id) ? id : '',
                values: [clean(info), ...cells.map(clean), change]
            });
        }
        if (!rows.length) continue;
        let pager;
        for (let region = root; region && !pager; region = region.parentElement) {
            pager = find(region, '.aurora-pagination, .ant-pagination');
        }
        const current = pager && find(pager, '.aurora-pagination-item-active, .ant-pagination-item-active, [aria-current="page"]');
        const count = pager?.innerText.match(/共\s*([\d,]+)\s*(?:条|个|件)/);
        const button = pager && find(pager, nextSelector);
        const disabled = ':disabled, [aria-disabled="true"], .aurora-pagination-disabled, .ant-pagination-disabled';
        return {
            columns: [...columns, '排名变化'], rows, range,
            number: current ? Number(clean(current)) : null,
            total: count ? Number(count[1].replaceAll(',', '')) : null,
            next: button ? !button.matches(disabled) && !button.querySelector(disabled) : null
        };
    }
    return null;
}

const nextSelector = '.aurora-pagination-next, .ant-pagination-next';
const snapshot = page => page.evaluate(readVisibleTable, nextSelector);
const fingerprint = part => part && JSON.stringify([part.columns, part.rows]);

async function collectProductTable({ page, target, progress, signal, confirmFilters, previous, pendingTables, retryTable }) {
    const table = productTable();
    let count = 0;
    for (let number = 1; ; number++) {
        const deadline = Date.now() + 25000;
        let idleSince = Date.now();
        let part, candidate;
        for (;;) {
            await confirmFilters();
            part = await snapshot(page);
            const key = pendingTables.size ? null : fingerprint(part);
            if (key && key !== previous && key === candidate && (part.number === null || part.number === number)) break;
            if (Date.now() >= deadline) throw new ReportError('未能确认第 ' + number + ' 页的商品排名，请检查罗盘表格和分页');
            if (pendingTables.size) idleSince = Date.now();
            else if ((!part || key === previous) && await retryTable(number, Date.now() - idleSince >= 2600)) {
                idleSince = Date.now();
            }
            candidate = key;
            await delay(220, null, { signal });
        }
        await confirmFilters();
        if (part.range && (part.range[0] !== target.from || part.range[1] !== target.to)) {
            throw new ReportError('罗盘显示的日期与所选周期不符，未保存本次结果');
        }
        const done = table.append({ ...part, number: part.number ?? number });
        count += part.rows.length;
        const quantity = part.total === null ? count : count + '/' + part.total;
        progress('第 ' + number + ' 页 已采集 ' + quantity + ' 条');
        if (done) return table.result();
        previous = candidate;
        const next = page.locator(nextSelector).filter({ visible: true });
        await pointAt(page, next, 8000);
        await confirmFilters();
        await next.click({ timeout: 8000 });
    }
}

module.exports = { productTable, collectProductTable, previousTable: async page => fingerprint(await snapshot(page)) };
