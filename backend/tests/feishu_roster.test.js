const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx-js-style/dist/xlsx.bundle.js');
const { rosterRecords } = require('../src/collector/feishu-roster');

function fixture(sheets) {
    const book = XLSX.utils.book_new();
    for (const [name, rows] of Object.entries(sheets)) {
        XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
    }
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

test('同步各月份的直播班次，保留原始文本、空位和跨夜时间，排除个人出勤区', () => {
    const source = '兼职 小陈\r\n23：30-1:00';
    const bytes = fixture({
        说明: [['姓名', '时间段'], ['小陈', '9:00-19:00']],
        本月: [
            ['日期', '2026/12/16', null, '2026-12-17'], ['主播', '星期三'], ['小陈', '9:00-18:00'],
            ['直播号', '测试店（活动）'], ['时间', '主播', '中控', '主播', '中控'],
            ['', source, '小南 18.00--22:00', '9:00-10:00'], ['', '休息'],
            ['个人排班'], ['小北', '13:00-16:00']
        ],
        旧表: [['日期', '20259/3'], ['直播号', '老店'], ['时间'], ['', '小北 10:00-13:00']]
    });
    const rows = rosterRecords(bytes);
    assert.equal(rows.length, 4);
    const [anchor, control, empty, old] = rows;
    assert.equal(anchor.人员, '兼职 小陈');
    assert.equal(anchor.店铺, '测试店（活动）');
    assert.equal(anchor.日期, Date.parse('2026-12-16T00:00:00+08:00'));
    assert.equal(anchor.岗位, '主播');
    assert.equal(anchor.时段, '23:30-1:00');
    assert.equal(anchor.工时, 1.5);
    assert.equal(anchor.原始排班, source);
    assert.equal(anchor.单元格, 'B6');
    assert.equal(control.岗位, '中控');
    assert.equal(control.人员, '小南');
    assert.equal(control.工时, 4);
    assert.equal(empty.人员, null);
    assert.equal(empty.店铺, null);
    assert.equal(old.工作表, '旧表');
    assert.equal(old.日期, Date.parse('2025-09-03T00:00:00+08:00'));
    assert.equal(new Set(rows.map(row => row.同步标识)).size, 4);
    assert.deepEqual(rosterRecords(bytes), rows);
});

test('旧版一格多班可按姓名在时间前或后拆分，保留工作表与格内序号', () => {
    const records = name => rosterRecords(fixture({
        旧版: [
            ['直播排班', '2025-03-01'], ['', '周六'], ['测试店'],
            ['主播', name + '\n9：30-13：30\n小王\n13：30-17：30'],
            ['抖音场控', '9:30-12:30\r\n小张\r\n12:30-17:30\r\n小吴'],
            ['个人排班'], ['小林', '9:30-15:30']
        ]
    }));
    const rows = records('小林');
    assert.deepEqual(rows.map(row => [row.岗位, row.人员, row.工时, row.单元格]), [
        ['主播', '小林', 4, 'B4'], ['主播', '小王', 4, 'B4'],
        ['场控', '小张', 3, 'B5'], ['场控', '小吴', 5, 'B5']
    ]);
    assert.ok(rows.every(row => row.店铺 === '测试店'));
    assert.notEqual(rows[0].同步标识, rows[1].同步标识);
    assert.deepEqual(records('新人').map(row => row.同步标识), rows.map(row => row.同步标识));
});

test('旧表写作 24:30 时按次日计算并保留原文，连续时段共享同一个姓名', () => {
    const raw = '小林\n18:00-20:30\n22:30-24：30';
    const rows = rosterRecords(fixture({ 旧表: [
        ['', '2025/3/10'], ['测试店'], ['主播', raw], ['场控']
    ] }));
    assert.deepEqual(rows.map(r => [r.人员, r.时段, r.工时, r.原始排班]), [
        ['小林', '18:00-20:30', 2.5, raw], ['小林', '22:30-24:30', 2, raw]
    ]);
});
