const XLSX = require('xlsx-js-style/dist/xlsx.bundle.js');
const { readGrid, civilDate, readShift, shiftPattern } = require('../presentation/renderer/performance/calculation');

const shiftPrefix = 'wa:shift:';

function shiftsInCell(raw) {
    const text = raw.replace(/(\d)[.。“](?=\d{2})/g, '$1:').replace(/-{2,}/g, '-');
    const times = [...text.matchAll(new RegExp(shiftPattern.source, 'g'))];
    if (!times.length) return [];
    if (times.length === 1) return [readShift(text, true)].filter(Boolean);
    // 旧表有两种顺序，同一格内每段均为姓名在前，或均为时间在前。
    const timeFirst = !text.slice(0, times[0].index).trim();
    const shifts = times.map((match, i) => {
        const start = timeFirst ? match.index : i ? times[i - 1].index + times[i - 1][0].length : 0;
        const end = timeFirst ? times[i + 1]?.index : match.index + match[0].length;
        return readShift(text.slice(start, end), true);
    }).filter(Boolean);
    const named = shifts.filter(shift => shift.person);
    if (named.length === 1) for (const shift of shifts) shift.person ||= named[0].person;
    return shifts;
}

function rosterRecords(bytes) {
    const book = XLSX.read(bytes.subarray(), { type: 'buffer', cellHTML: false, cellFormula: false, cellText: false });
    const records = [];
    for (const name of book.SheetNames) {
        if (!book.Sheets[name]['!ref']) continue;
        const { rows, firstColumn } = readGrid(book, name);
        const dates = rows[0]?.map(value => {
            // 部分历史表把 2025/9/3 写成了 20259/3。
            if (typeof value === 'string') value = value.replace(/^(\d{4})(\d{1,2})\//, '$1/$2/');
            return civilDate(value, book.Workbook?.WBProps?.date1904 === true);
        });
        function add(r, c, date, store, role) {
            const raw = rows[r]?.[c];
            if (!date || typeof raw !== 'string') return;
            const cell = XLSX.utils.encode_cell({ r, c: c + firstColumn });
            for (const [index, shift] of shiftsInCell(raw).entries()) {
                records.push({
                    人员: shift.person || null, 岗位: role, 日期: Date.parse(date + 'T00:00:00+08:00'),
                    店铺: String(store ?? '').trim() || null, 时段: shift.time,
                    工时: Number(((shift.endMinute - shift.startMinute) / 60).toFixed(2)),
                    工作表: name, 单元格: cell, 原始排班: raw,
                    同步标识: shiftPrefix + name + '!' + cell + '#' + (index + 1)
                });
            }
        }
        const markers = rows.flatMap((row, i) => String(row[0]).trim() === '直播号' ? [i] : []);
        for (const [i, marker] of markers.entries()) {
            let end = markers[i + 1] ?? rows.length;
            for (let r = marker + 2; r < end; r++) {
                if (/^个人(?:排班|出勤|考勤)(?:表|区)?$/.test(String(rows[r][0]).trim())) end = r;
            }
            for (let c = 1; c < dates.length; c += 2) {
                for (let r = marker + 2; r < end; r++) {
                    add(r, c, dates[c], rows[marker][c], '主播');
                    add(r, c + 1, dates[c], rows[marker][c], '中控');
                }
            }
        }
        if (markers.length) continue;
        for (let r = 1; r + 1 < rows.length; r++) {
            const role = String(rows[r + 1][0]).trim().match(/(中控|场控)$/)?.[1];
            if (String(rows[r][0]).trim() !== '主播' || !role || !rows[r - 1][0]) continue;
            for (let c = 1; c < dates.length; c++) {
                add(r, c, dates[c], rows[r - 1][0], '主播');
                add(r + 1, c, dates[c], rows[r - 1][0], role);
            }
        }
    }
    return records;
}

module.exports = { rosterRecords, shiftPrefix };
