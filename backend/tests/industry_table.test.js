const test = require('node:test');
const assert = require('node:assert/strict');
const { ReportError } = require('../src/collector/qianchuan-browser/network');
const { productTable } = require('../src/collector/industry/product-table');

function sample(number, count, total = 12) {
    return {
        number, total, next: number === 1, columns: ['商品信息', '店铺信息', '点击次数', '排名变化'],
        rows: Array.from({ length: count }, (_, i) => {
            const rank = (number - 1) * 10 + i + 1;
            return { rank, values: ['女鞋' + rank, '同一店', '99', '↑ 3'], id: String(rank) };
        })
    };
}

test('前三名仅展示徽章时通过第四名校准，同店多款保留，完整 ID 作为独立列', () => {
    const table = productTable();
    const first = sample(1, 10);
    first.rows.slice(0, 3).forEach(row => { row.rank = null; });
    assert.equal(table.append(first), false);
    assert.equal(table.append(sample(2, 2)), true);
    const result = table.result();
    assert.deepEqual(result.columns, ['商品信息', '商品ID', '店铺信息', '点击次数', '排名变化']);
    assert.deepEqual(result.rows[0], { label: '1', values: ['女鞋1', '1', '同一店', '99', '↑ 3'] });
    assert.equal(result.rows.length, 12);
});

test('分页器确认末页时无需显示总条数，缺少 ID 时不编造编号', () => {
    const table = productTable();
    const one = { ...sample(1, 4), total: null, next: false };
    for (const row of one.rows) row.id = '';
    assert.equal(table.append(one), true);
    assert.deepEqual(table.result().columns, one.columns);
});

test('表格采集拒绝页码错乱、行数异常、重复商品、排名中断、无法确认末页和分页总数改变', () => {
    for (const mutate of [
        part => { part.number = 1; },
        part => { part.rows.pop(); },
        part => { part.rows[0].rank = 12; },
        part => { part.rows[1].id = '1'; },
        part => { part.rows[0].values.pop(); },
        part => { part.rows[1].values[0] = ''; },
        part => { part.next = true; },
        part => { part.total = 13; },
        part => { part.columns[2] = '成交'; }
    ]) {
        const table = productTable();
        table.append(sample(1, 10));
        const tail = sample(2, 2);
        mutate(tail);
        assert.throws(() => table.append(tail), ReportError);
    }
    const first = sample(1, 10);
    for (const patch of [
        { next: null, total: null }, { next: false }, { total: 201 },
        { rows: first.rows.slice(0, 3).map(row => ({ ...row, rank: null })) }
    ]) assert.throws(() => productTable().append({ ...first, ...patch }), ReportError);
});
