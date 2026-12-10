const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const XLSX = require('xlsx-js-style');
const ExcelJS = require('exceljs');

function loadPerformance() {
    const context = vm.createContext({ File, XLSX, ExcelJS });
    context.window = context;
    for (const name of ['calculation', 'analysis']) {
        const filename = path.join(__dirname, '../src/presentation/renderer/performance', name + '.js');
        vm.runInContext(readFileSync(filename, 'utf8'), context, { filename });
    }
    return { calc: context.performanceCalc, analysis: context.performanceAnalysis };
}

function workbook(rows) {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '12月');
    return book;
}

test('performance reports match overnight anchor and controller shifts with repeated and missing hours', async () => {
    const { calc } = loadPerformance();
    const [shoes, official, womens] = calc.stores;
    const schedule = workbook([
        ['日期', '2026-12-01', '', '2026-12-02'],
        ['直播号', shoes, '', official],
        ['', '主播', '中控', '主播'],
        ['', '月华\n22:30-00:30', '阿衡\n23:30-00:30', '青禾\n8:00-9:00'],
        ['', '星月\n0:00-1:00', '休']
    ]);
    const file = new File(['\uFEFF日期,时段,消耗,GMV,1小时内退款率\r\n' + [
        '2026-12-01,22:00:00,10,100,5%', '2026-12-01,23:00:00,20,400,10%',
        '2026-12-01,23:00:00,4,60,10%', '2026-12-02,00:00:00,40,800,2%'
    ].join('\r\n')], '直播小时明细.csv');
    const result = await calc.createReports({ workbook: schedule, sheetName: '12月', details: { [shoes]: file }, includeEmptyStores: true });
    assert.equal(result.totalFile.name, '直播间业绩汇总.xlsx');
    const rowsFor = async (report) => {
        const book = await calc.readWorkbook(report);
        return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' });
    };
    const rows = await rowsFor(result.totalFile);
    assert.deepEqual(rows[1], ['2026-12-01', '22:30-0:30', '月华', 2, 910, 49, '', '', '', '23:30-0:30', '阿衡', 1, 630]);
    assert.deepEqual(rows[2].slice(2, 6), ['星月', 1, 0, 0]);
    assert.equal(rows[3][0], '总和');
    assert.equal(rows.length, 4);
    assert.deepEqual(await rowsFor(result.storeFiles[shoes]), rows);
    const storeWithoutMetrics = await rowsFor(result.storeFiles[official]);
    assert.deepEqual(storeWithoutMetrics[1].slice(2, 6), ['青禾', 1, '', '']);
    assert.equal((await rowsFor(result.storeFiles[womens])).length, 1);
    await assert.rejects(calc.createReports({ workbook: schedule }), /至少/);
});

test('duration and part-time hours retain the full-time baseline from another shop', async () => {
    const { calc, analysis } = loadPerformance();
    const [shoes] = calc.stores;
    const book = workbook([
        ['日期', '2026-12-01', '', '2026-12-02'],
        ['直播号', 'chikoku时尚旗舰店', '', shoes],
        ['', '主播', '中控', '主播'],
        ['', '小叶\n9:00-11:00', '休', '兼职-小叶\n9:30-10:30'],
        ['', '休', '休', '兼职-小罗\n11:00-12:00']
    ]);
    const shifts = calc.readSchedule(book, '12月');
    const duration = analysis.readDuration(book, '12月');
    assert.equal(duration.totalHours, 4);
    const model = await analysis.partTime({ shifts, sheetName: '12月' });
    assert.equal(model.totalHours, 1);
    assert.equal(model.rows[0].person, '小叶');
    assert.equal(model.unmatched[0].person, '小罗');
    assert.equal(model.money.hourly.rows[0].amount, null);
    assert.equal(model.money.summary.rows[0].amount, null);
    const hourly = { [shoes]: new File(['日期,时段,GMV\n2026-12-02,9,\n2026-12-02,10,0'], '小时.csv') };
    const result = await analysis.partTime({ shifts, sheetName: '12月', hourly });
    const shiftAmount = result.money.hourly.rows[0];
    assert.equal(shiftAmount.amount, 0);
    assert.match(shiftAmount.reason, /部分/);
    assert.equal(shiftAmount.refs.length, 1);
});

test('the audit export identifies differing shift hours and marks the two source fields', async () => {
    const { calc, analysis } = loadPerformance();
    const store = calc.stores[0];
    const sourceFile = (hours) => {
        const book = workbook([
            ['日期', '主播时间', '主播人员', '主播时长', '时间段成交'],
            ['2026-12-01', '9:00-11:00', '青禾', hours, 0]
        ]);
        return new File([XLSX.write(book, { type: 'array', bookType: 'xlsx' })], store + '.xlsx');
    };
    const automatic = sourceFile(2);
    const comparison = await analysis.compare({
        generated: { [store]: automatic }, manual: { [store]: sourceFile(1.5) }
    });
    const audit = analysis.comparisonWorkbook(comparison, { review: true });
    assert.equal(audit.name, '审查汇总.xlsx');
    const result = new ExcelJS.Workbook();
    await result.xlsx.load(await audit.arrayBuffer());
    const sheet = result.getWorksheet('审查结果');
    assert.equal(sheet.getCell('J2').value, '时长不一致');
    assert.equal(sheet.getCell('F2').value, 2);
    assert.equal(sheet.getCell('I2').value, 1.5);
    for (const cell of ['F2', 'I2']) assert.match(sheet.getCell(cell).fill.fgColor.argb, /FFC7CE$/);
    assert.match(sheet.getCell('L2').value, /D2/);
    assert.match(sheet.getCell('M2').value, /D2/);
    assert.equal(result.getWorksheet('汇总').getCell('C2').value, 1);
    const noManual = await analysis.compare({ generated: { [store]: automatic } });
    assert.equal(analysis.comparisonWorkbook(noManual, { review: true }), null);
});
