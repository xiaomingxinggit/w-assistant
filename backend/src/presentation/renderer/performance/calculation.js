(() => {
    'use strict';

    const XLSX = typeof module === 'object' ? require('xlsx-js-style/dist/xlsx.bundle.js') : globalThis.XLSX;
    const stores = Object.freeze(['chikoku鞋类旗舰店', 'chikoku官方旗舰店', 'chikoku女鞋旗舰店']);
    const headers = [
        '', '主播时间', '主播人员', '主播时长', '时间段成交', '时间段消耗', '时间段roi', '当天整体roi',
        '', '中控时间', '中控人员', '中控时长', '时间段成交'
    ];
    const shiftPattern = /(\d{1,2})\s*[:：]\s*(\d{1,2})\s*[-－–—~～至到]\s*(\d{1,2})\s*[:：]\s*(\d{1,2})/;
    const dayMinutes = 24 * 60;
    const dayMilliseconds = dayMinutes * 60000;
    const spreadsheetMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const hourlyHeaders = {
        date: ['日期', 'date'],
        hour: ['时段', '时间', 'hour', 'time'],
        cost: ['消耗', '消耗金额', 'cost', 'spend'],
        gmv: ['gmv', '成交金额', '支付金额', '时间段成交'],
        refundRate1h: ['1小时内退款率', '1小时退款率', 'refundrate1h']
    };

    function cellText(value) {
        return String(value ?? '').replace(/\u3000/g, ' ').trim();
    }

    async function readWorkbook(file) {
        if (!file) throw new Error('请选择需要读取的文件。');
        if (/\.csv$/i.test(file.name)) {
            return XLSX.read((await file.text()).replace(/^\uFEFF/, ''), { type: 'string', raw: true });
        }
        return XLSX.read(await file.arrayBuffer(), { type: 'array' });
    }

    function readGrid(workbook, sheetName = workbook.SheetNames[0]) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) throw new Error(`无法读取工作表 ${sheetName || ''}。`);
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, range: 0, raw: true, defval: null, blankrows: true });
        const firstColumn = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']).s.c : 0;
        return { rows, sheetName, firstColumn };
    }

    function civilDate(value, date1904) {
        if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
        let parts;
        if (typeof value === 'number') {
            const excelDate = XLSX.SSF.parse_date_code(value, { date1904 });
            if (excelDate) parts = [excelDate.y, excelDate.m, excelDate.d];
        } else {
            const match = cellText(value).match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:\D|$)/);
            if (match) parts = match.slice(1);
        }
        if (!parts) return '';
        const date = parts.map((part, i) => String(part).padStart(i === 0 ? 4 : 2, '0')).join('-');
        const instant = new Date(date + 'T00:00:00Z');
        return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === date ? date : '';
    }

    function readShift(value, allowExtendedEnd = false) {
        const rawShift = cellText(value);
        const match = rawShift.match(shiftPattern);
        if (!match) return null;

        const [fromHour, fromMinute, toHour, toMinute] = match.slice(1).map(Number);
        if (fromHour > 24 || toHour > 24 || fromMinute > 59 || toMinute > 59
            || (fromHour === 24 && fromMinute !== 0) || (!allowExtendedEnd && toHour === 24 && toMinute !== 0)) return null;

        const startMinute = fromHour * 60 + fromMinute;
        let endMinute = toHour * 60 + toMinute;
        while (endMinute <= startMinute) endMinute += dayMinutes;
        const person = `${rawShift.slice(0, match.index)} ${rawShift.slice(match.index + match[0].length)}`
            .split(/\r?\n/).filter((line) => !shiftPattern.test(line)).join(' ').replace(/\s+/g, ' ').trim();
        const time = `${fromHour}:${String(fromMinute).padStart(2, '0')}-${toHour}:${String(toMinute).padStart(2, '0')}`;
        return { person, time, rawShift, startMinute, endMinute };
    }

    function readSchedule(workbook, selectedSheet) {
        const { rows, sheetName, firstColumn } = readGrid(workbook, selectedSheet);
        const markerRows = [];
        for (const [index, row] of rows.entries()) {
            if (cellText(row[0]) === '直播号') markerRows.push(index);
        }
        const schedule = [];
        const date1904 = workbook.Workbook?.WBProps?.date1904 === true;
        for (const [index, marker] of markerRows.entries()) {
            const titles = rows[marker];
            const nextMarker = markerRows[index + 1] ?? rows.length;
            for (let column = 1; column < titles.length; column += 2) {
                const storeTitle = cellText(titles[column]);
                const store = stores.find((name) => storeTitle.startsWith(name)) ?? storeTitle;
                const date = civilDate(rows[0]?.[column], date1904);
                if (!store || !date || cellText(rows[marker + 1]?.[column]) === '中控') continue;
                const group = `${marker}:${column}`;
                for (let row = marker + 2; row < nextMarker; row++) {
                    for (const [offset, role] of ['主播', '中控'].entries()) {
                        const shift = readShift(rows[row]?.[column + offset]);
                        if (!shift) continue;
                        const cell = XLSX.utils.encode_cell({ r: row, c: firstColumn + column + offset });
                        schedule.push({ date, store, role, sheetName, cell, group, ...shift });
                    }
                }
            }
        }
        return schedule;
    }

    function rosterSheets(book, range) {
        const matching = new Map();
        let latest = '';
        // 历史整月的次月首日只用于匹配上月跨夜班的小时明细。
        const overnight = range && range.startDate.endsWith('-01') && range.endDate.endsWith('-01') && range.endDate > range.startDate;
        for (const name of book.SheetNames) {
            const ref = book.Sheets[name]['!ref'];
            if (!ref) continue;
            const { s, e } = XLSX.utils.decode_range(ref);
            if ((e.c - s.c + 1) * (e.r + 1) > 2_000_000) throw new Error('排班表范围过大。');
            for (const shift of readSchedule(book, name)) {
                if (shift.role !== '主播' || !stores.includes(shift.store) ||
                    /^(?:休|休息|待定|空班|-+)?$/.test(shift.person.replace(/^兼职[\s_—–~～:：-]*/, ''))) continue;
                const month = shift.date.slice(0, 7);
                if (month > latest) latest = month;
                if (range && (shift.date < range.startDate || shift.date > range.endDate || (overnight && shift.date === range.endDate))) continue;
                const previous = matching.get(name);
                if (!previous || (range ? month < previous : month > previous)) matching.set(name, month);
            }
        }
        const sheets = [...matching.keys()].sort((a, b) => range
            ? matching.get(a).localeCompare(matching.get(b)) : matching.get(b).localeCompare(matching.get(a)));
        return { latest, sheets };
    }

    function parseAmount(value) {
        const sample = typeof value === 'object' ? value?.result : value;
        const entry = typeof sample === 'number' ? sample : cellText(sample).replace(/[,￥¥\s]/g, '');
        if (entry === '') return undefined;
        const number = Number(entry);
        return Number.isFinite(number) ? number : undefined;
    }

    function parseRefund(value) {
        const text = cellText(value);
        if (!text) return undefined;
        const percent = text.endsWith('%');
        const number = Number(percent ? text.slice(0, -1) : text);
        return Number.isFinite(number) ? number / (percent ? 100 : 1) : undefined;
    }

    function hourOfDay(value) {
        if (typeof value === 'number') {
            if (Number.isInteger(value) && value >= 0 && value < 24) return value;
            if (value > 0 && value < 1) return Math.floor(value * 24 + 1e-9);
            return undefined;
        }
        if (value instanceof Date && Number.isFinite(value.getTime())) return value.getHours();
        const text = cellText(value).replaceAll('：', ':');
        const match = text.match(/^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}[ T])?([01]?\d|2[0-3])(?::[0-5]\d(?::[0-5]\d)?)?(?:\s*[-–至]\s*[0-2]?\d:[0-5]\d(?::[0-5]\d)?)?$/);
        return match ? Number(match[1]) : undefined;
    }

    function syncedDetailRange(snapshot) {
        const { startDate, endDate, rows } = snapshot?.data ?? {};
        if (!stores.includes(snapshot?.shop) || !startDate || !endDate || civilDate(startDate) !== startDate
            || civilDate(endDate) !== endDate || startDate > endDate || !Array.isArray(rows)) return;
        return { startDate, endDate, rows };
    }

    function groupSyncedDetails(snapshots) {
        const groups = new Map();
        for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
            const range = syncedDetailRange(snapshot);
            if (!range) continue;
            const collectedAt = Date.parse(snapshot.collectedAt);
            if (!Number.isFinite(collectedAt)) continue;

            const { startDate, endDate } = range;
            const key = `${startDate}/${endDate}`;
            const group = groups.get(key) ?? { key, startDate, endDate, byStore: {} };
            const current = group.byStore[snapshot.shop];
            const currentTime = Date.parse(current?.collectedAt);
            if (!current || collectedAt > currentTime || (collectedAt === currentTime && snapshot.date > current.date)) {
                group.byStore[snapshot.shop] = snapshot;
            }
            groups.set(key, group);
        }
        return [...groups.values()].sort((a, b) => b.endDate.localeCompare(a.endDate) || b.startDate.localeCompare(a.startDate));
    }

    function syncedDetailFile(snapshot) {
        const range = syncedDetailRange(snapshot);
        if (!range) throw new Error('同步的千川小时明细缺少有效统计区间。');
        const { startDate, endDate, rows } = range;
        const lines = ['日期,时段,消耗,GMV,1小时内退款率'];
        for (const row of rows) {
            const { date, time, cost, gmv, refundRate1h } = row ?? {};
            if (!date || civilDate(date) !== date || date < startDate || date > endDate
                || typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):00:00$/.test(time)
                || ![cost, gmv, refundRate1h].every(Number.isFinite)) {
                throw new Error('同步的千川小时明细包含无法读取的行。');
            }
            lines.push([date, time, cost, gmv, refundRate1h].join(','));
        }
        return new File(['\uFEFF' + lines.join('\r\n')], `${snapshot.shop}_${startDate}_${endDate}.csv`, { type: 'text/csv;charset=utf-8' });
    }

    async function readHourly(file, { requireCost = true } = {}) {
        const workbook = await readWorkbook(file);
        const { rows, sheetName, firstColumn } = readGrid(workbook);
        const required = requireCost ? ['date', 'hour', 'cost', 'gmv'] : ['date', 'hour', 'gmv'];
        let columns;
        const headerIndex = rows.slice(0, requireCost ? 20 : 30).findIndex((row) => {
            const labels = row.map((label) => cellText(label).toLowerCase().replace(/\s/g, ''));
            columns = Object.fromEntries(Object.entries(hourlyHeaders).map(([field, aliases]) => [
                field, labels.findIndex((label) => aliases.includes(label))
            ]));
            return required.every((field) => columns[field] >= 0);
        });
        if (headerIndex < 0) {
            throw new Error(requireCost ? '千川明细表缺少日期、时段、消耗或 GMV。' : '千川明细表缺少日期、时段或 GMV。');
        }

        const totals = new Map();
        const date1904 = workbook.Workbook?.WBProps?.date1904 === true;
        for (let index = headerIndex + 1; index < rows.length; index++) {
            const row = rows[index];
            const date = civilDate(row[columns.date], date1904);
            const hour = hourOfDay(row[columns.hour]);
            if (!date || hour === undefined) continue;

            const sourceGmv = parseAmount(row[columns.gmv]);
            const gmv = sourceGmv ?? 0;
            const refundRate = parseRefund(row[columns.refundRate1h]);
            const key = `${date}|${hour}`;
            const metric = totals.get(key) ?? { cost: 0, gmv: 0, refundGmv: 0, refundBase: 0, refundRate: undefined, refs: [] };
            metric.cost += parseAmount(row[columns.cost]) ?? 0;
            metric.gmv += gmv;
            if (refundRate !== undefined && sourceGmv !== undefined) {
                metric.refundGmv += gmv * refundRate;
                metric.refundBase += gmv;
                metric.refundRate = refundRate;
            }
            if (sourceGmv !== undefined) {
                const cell = XLSX.utils.encode_cell({ r: index, c: firstColumn + columns.gmv });
                metric.refs.push(`${sheetName}!${cell}`);
            }
            totals.set(key, metric);
        }
        return new Map([...totals].map(([key, { cost, gmv, refundGmv, refundBase, refundRate, refs }]) => [
            key, { cost, gmv, hasGMV: refs.length > 0, refundRate1h: refundBase ? refundGmv / refundBase : refundRate, refs }
        ]));
    }

    function roundCurrency(amount) {
        const scaled = amount * 100;
        const low = Math.floor(scaled);
        const midpoint = Math.abs(scaled - low - 0.5) < 1e-9;
        return (midpoint ? low + Math.abs(low % 2) : Math.round(scaled)) / 100;
    }

    function shiftValue(hourly, shift) {
        const { date, startMinute, endMinute } = shift;
        const dayOrigin = Date.parse(`${date}T00:00:00Z`);
        let gmv = 0, cost = 0, minutesMatched = 0;
        for (let cursor = Math.floor(startMinute / 60) * 60; cursor < endMinute; cursor += 60) {
            const daysLater = Math.floor(cursor / dayMinutes);
            const hour = (cursor % dayMinutes) / 60;
            const hourDate = new Date(dayOrigin + daysLater * dayMilliseconds).toISOString().slice(0, 10);
            const metric = hourly.get(`${hourDate}|${hour}`);
            if (!metric) continue;

            const minutes = Math.min(cursor + 60, endMinute) - Math.max(cursor, startMinute);
            cost += metric.cost * (minutes / 60);
            gmv += metric.gmv * (minutes / 60);
            minutesMatched += minutes;
        }
        return { gmv: roundCurrency(gmv), cost: roundCurrency(cost), minutesMatched };
    }

    function reportRows(schedule, hourly) {
        const groups = new Map();
        for (const shift of schedule) {
            const group = groups.get(shift.group) ?? { date: shift.date, 主播: [], 中控: [] };
            group[shift.role].push(shift);
            groups.set(shift.group, group);
        }
        const rows = [];
        for (const group of groups.values()) {
            const size = Math.max(group.主播.length, group.中控.length);
            for (let index = 0; index < size; index++) {
                const cells = Array(headers.length).fill('');
                cells[0] = group.date;
                for (const [role, column] of [['主播', 1], ['中控', 9]]) {
                    const shift = group[role][index];
                    if (!shift) continue;
                    cells[column] = shift.time;
                    cells[column + 1] = shift.person;
                    cells[column + 2] = Number(((shift.endMinute - shift.startMinute) / 60).toFixed(2));
                    if (hourly && shift.person) {
                        const value = shiftValue(hourly, shift);
                        cells[column + 3] = value.gmv;
                        if (role === '主播') cells[column + 4] = value.cost;
                    }
                }
                rows.push(cells);
            }
            rows.push(['总和']);
        }
        return rows;
    }

    function workbookFile(name, rows) {
        const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
        sheet['!cols'] = [14, 14, 18, 10, 12, 12, 12, 12, 4, 14, 18, 10, 12].map((wch) => ({ wch }));
        sheet['!freeze'] = { xSplit: 0, ySplit: 1 };
        const edge = { style: 'thin', color: { rgb: 'D9E2F3' } };
        const cellStyle = {
            border: { top: edge, right: edge, bottom: edge, left: edge },
            alignment: { horizontal: 'center', vertical: 'center', wrapText: true }
        };
        const headingStyle = {
            ...cellStyle,
            font: { bold: true, color: { rgb: 'FFFFFF' } },
            fill: { patternType: 'solid', fgColor: { rgb: '2F75B5' } }
        };
        for (let row = 0; row <= rows.length; row++) {
            for (let column = 0; column < headers.length; column++) {
                const address = XLSX.utils.encode_cell({ r: row, c: column });
                const cell = sheet[address] ??= { t: 's', v: '' };
                cell.s = row === 0 ? headingStyle : cellStyle;
            }
        }
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, sheet, 'Sheet1');
        return new File([XLSX.write(book, { bookType: 'xlsx', type: 'array' })], name, { type: spreadsheetMime });
    }

    async function createReports({ scheduleFile, workbook, sheetName, details = {}, includeEmptyStores = false }) {
        const selected = stores.filter((name) => details[name]);
        if (!selected.length) throw new Error('请至少上传一个直播间的千川小时级明细文件。');
        const schedule = readSchedule(workbook ?? await readWorkbook(scheduleFile), sheetName);
        if (!schedule.length) throw new Error('没有识别到排班班次，请检查工作表。');

        const hourly = new Map(await Promise.all(selected.map(async (store) => [store, await readHourly(details[store])])));
        const totalRows = [];
        const storeFiles = {};
        for (const store of includeEmptyStores ? stores : selected) {
            const rows = reportRows(schedule.filter((shift) => shift.store === store), hourly.get(store));
            if (hourly.has(store)) totalRows.push(...rows);
            storeFiles[store] = workbookFile(`${store}.xlsx`, rows);
        }
        return { totalFile: workbookFile('直播间业绩汇总.xlsx', totalRows), storeFiles };
    }

    if (typeof module === 'object') {
        module.exports = { rosterSheets, readGrid, civilDate, readShift, shiftPattern };
        return;
    }
    window.performanceCalc = Object.freeze({
        stores, readWorkbook, readSchedule, rosterSheets, readHourly, shiftValue, createReports, groupSyncedDetails, syncedDetailFile
    });
})();
