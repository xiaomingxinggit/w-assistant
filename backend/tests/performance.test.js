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

test('synced detail groups keep exact date ranges and choose the latest snapshot per store', () => {
    const { calc } = loadPerformance();
    const [shoes, official] = calc.stores;
    const firstDate = '2026-12-01';
    const secondDate = '2026-12-02';
    const endDate = '2026-12-10';
    const original = {
        shop: shoes, date: firstDate, collectedAt: '2026-12-11T00:00:00.000Z',
        data: { startDate: firstDate, endDate, rows: [] }
    };
    const newer = { ...original, collectedAt: '2026-12-11T01:00:00.000Z' };
    const duplicateRangeDifferentArchiveDay = { ...newer, date: secondDate };
    const otherStore = { ...original, shop: official };
    const laterStart = { ...original, data: { ...original.data, startDate: secondDate } };
    const earlierEnd = { ...original, data: { ...original.data, endDate: '2026-12-08' } };
    const result = calc.groupSyncedDetails([
        duplicateRangeDifferentArchiveDay, earlierEnd, original, laterStart, otherStore, newer,
        { ...original, collectedAt: '无效日期' }, { ...original, shop: '未知门店' }
    ]);
    assert.deepEqual(Array.from(result, ({ key }) => key), [
        '2026-12-02/2026-12-10', '2026-12-01/2026-12-10', '2026-12-01/2026-12-08'
    ]);
    assert.equal(result[0].byStore[shoes], laterStart);
    assert.equal(result[0].byStore[official], undefined);
    assert.equal(result[1].byStore[shoes], duplicateRangeDifferentArchiveDay);
    assert.equal(result[1].byStore[official], otherStore);
    assert.equal(result[2].byStore[shoes], earlierEnd);
});

test('synced detail CSV preserves metrics and feeds the normal performance calculation', async () => {
    const { calc } = loadPerformance();
    const shop = calc.stores[0];
    const startDate = '2026-12-01';
    const endDate = '2026-12-02';
    const snapshot = {
        shop, date: startDate, collectedAt: '2026-12-03T00:00:00.000Z',
        data: { startDate, endDate, rows: [
            { date: startDate, time: '23:00:00', cost: 6, gmv: 120, refundRate1h: 0.123456789 },
            { date: endDate, time: '00:00:00', cost: 4, gmv: 80, refundRate1h: 0.05 },
            { date: endDate, time: '01:00:00', cost: 0, gmv: 0, refundRate1h: 0 }
        ] }
    };
    const file = calc.syncedDetailFile(snapshot);
    assert.equal(file.name, `${shop}_${startDate}_${endDate}.csv`);
    assert.equal(file.type, 'text/csv;charset=utf-8');
    assert.deepEqual(Array.from(new Uint8Array(await file.arrayBuffer()).slice(0, 3)), [0xef, 0xbb, 0xbf]);
    const hourly = await calc.readHourly(file);
    const lastHour = hourly.get(`${startDate}|23`);
    assert.equal(lastHour.cost, 6);
    assert.equal(lastHour.gmv, 120);
    assert.ok(Math.abs(lastHour.refundRate1h - 0.123456789) < 1e-12);
    assert.equal(hourly.get(`${endDate}|1`).hasGMV, true);
    assert.equal(hourly.get(`${endDate}|1`).gmv, 0);
    const empty = calc.syncedDetailFile({ ...snapshot, data: { ...snapshot.data, rows: [] } });
    assert.equal((await calc.readHourly(empty)).size, 0);

    const schedule = workbook([
        ['日期', startDate], ['直播号', shop], ['', '主播', '中控'], ['', '月华\n23:30-0:30', '休']
    ]);
    const report = await calc.createReports({ workbook: schedule, details: { [shop]: file } });
    const book = await calc.readWorkbook(report.totalFile);
    const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 });
    assert.deepEqual(rows[1].slice(2, 6), ['月华', 1, 100, 5]);
});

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

test('part-time pay retains the full-time baseline from another shop and both amount sources', async () => {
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
    const model = await analysis.partTime({ shifts, sheetName: '12月' });
    assert.equal(model.totalHours, 1);
    assert.equal(model.rows[0].person, '小叶');
    assert.equal(model.unmatched[0].person, '小罗');
    assert.equal(model.money.hourly.rows[0].amount, null);
    assert.equal(model.money.summary.rows[0].amount, null);
    const hourly = { [shoes]: new File(['日期,时段,GMV\n2026-12-02,9,\n2026-12-02,10,0'], '小时.csv') };
    const totals = workbook([
        ['日期', '主播时间', '主播人员', '主播时长', '时间段成交'],
        ['2026-12-02', '09:30-10:30', '兼职-小叶（临时）', 1, 48.5]
    ]);
    const generated = { [shoes]: new File([XLSX.write(totals, { type: 'array', bookType: 'xlsx' })], '分店汇总.xlsx') };
    const result = await analysis.partTime({ shifts, sheetName: '12月', hourly, generated });
    const shiftAmount = result.money.hourly.rows[0];
    assert.equal(shiftAmount.amount, 0);
    assert.match(shiftAmount.reason, /部分/);
    assert.equal(shiftAmount.refs.length, 1);
    assert.equal(result.money.summary.totalAmount, 48.5);
    assert.deepEqual(Array.from(result.money.summary.rows[0].refs), ['12月!E2']);
});

test('part-time shifts can still be identified by the schedule font color', async () => {
    const { calc, analysis } = loadPerformance();
    const schedule = new ExcelJS.Workbook();
    const sheetName = '12月';
    const sheet = schedule.addWorksheet(sheetName);
    sheet.addRows([
        ['日期', '2026-12-01'], ['直播号', calc.stores[0]], ['', '主播', '中控'],
        ['', '小叶\n9:00-10:00'], ['', '小叶\n10:00-11:30']
    ]);
    sheet.getCell('B5').font = { color: { argb: 'FFFF0000' } };
    const scheduleFile = new File([await schedule.xlsx.writeBuffer()], '排班表.xlsx');
    const shifts = calc.readSchedule(await calc.readWorkbook(scheduleFile), sheetName);
    const result = await analysis.partTime({ shifts, scheduleFile, sheetName });
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].cell, 'B5');
    assert.equal(result.rows[0].color, '#FF0000');
    assert.equal(result.colorHours, 1.5);
    assert.equal(result.prefixHours, 0);
});
