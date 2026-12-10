(() => {
    'use strict';

    const text = (value) => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
    const round = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
    const orderName = (left, right) => left.localeCompare(right, 'zh-CN');
    const hoursOf = (row) => row.hours ?? (row.endMinute - row.startMinute) / 60;

    function number(value) {
        const normalized = text(value).replace(/[,¥￥]/g, '');
        const result = normalized ? Number(normalized) : NaN;
        return Number.isFinite(result) ? result : null;
    }

    function groups(rows, groupBy) {
        const buckets = new Map();
        for (const row of rows) {
            const key = groupBy(row);
            if (!buckets.has(key)) buckets.set(key, []);
            buckets.get(key).push(row);
        }
        return buckets;
    }

    function sumHours(rows) {
        return round(rows.reduce((total, row) => total + hoursOf(row), 0));
    }

    function peopleHours(rows) {
        return [...groups(rows, (row) => row.person)].map(([person, shifts]) => ({
            person, totalHours: sumHours(shifts), shiftCount: shifts.length, rows: shifts,
            anchorHours: sumHours(shifts.filter((row) => row.role === '主播')),
            controllerHours: sumHours(shifts.filter((row) => row.role === '中控')),
            otherHours: sumHours(shifts.filter((row) => !['主播', '中控'].includes(row.role))),
            prefixHours: sumHours(shifts.filter((row) => row.hasPrefix)),
            colorHours: sumHours(shifts.filter((row) => !row.hasPrefix && row.color)),
            stores: [...new Set(shifts.map((row) => row.store))].sort(orderName)
        })).sort((a, b) => b.totalHours - a.totalHours || orderName(a.person, b.person));
    }

    function duration(shifts) {
        const rows = shifts.filter((row) => row.store && row.person && Number.isFinite(hoursOf(row)) && hoursOf(row) >= 0)
            .map((row) => ({ ...row, hours: hoursOf(row) }));
        const stores = [...groups(rows, (row) => row.store)].map(([store, records]) => ({
            store, totalHours: sumHours(records), people: peopleHours(records)
        })).sort((a, b) => orderName(a.store, b.store));
        return { rows, stores, people: peopleHours(rows), totalHours: sumHours(rows) };
    }

    function sheetData(workbook, sheetName) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) throw new Error(`找不到工作表 ${sheetName}`);
        const range = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : null;
        if (range) range.s = { c: 0, r: 0 };
        return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, ...(range && { range }) });
    }

    function dateValue(value, date1904) {
        const ymd = /^(\d{4})[./年-](\d{1,2})[./月-](\d{1,2})(?:日|\b)/.exec(text(value));
        if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
        if (typeof value !== 'number' || value < 1000) return '';
        const parts = XLSX.SSF.parse_date_code(value, { date1904 });
        return parts ? `${parts.y}-${String(parts.m).padStart(2, '0')}-${String(parts.d).padStart(2, '0')}` : '';
    }

    function timeValue(value) {
        const pair = /^(\d{1,2}):([0-5]?\d)(?:\s*)[-~—–至到](?:\s*)(\d{1,2}):([0-5]?\d)$/.exec(text(value));
        if (!pair || Number(pair[1]) > 24 || Number(pair[3]) > 24
            || (Number(pair[1]) === 24 && Number(pair[2])) || (Number(pair[3]) === 24 && Number(pair[4]))) return '';
        return `${Number(pair[1]) % 24}:${pair[2].padStart(2, '0')}-${Number(pair[3]) % 24}:${pair[4].padStart(2, '0')}`;
    }

    function personValue(value) {
        return text(value).replace(/\s*\([^()]*\)\s*$/, '').trim();
    }

    function personWithoutPrefix(value) {
        return personValue(value).replace(/^兼职[\s_—–·:：-]*/, '').trim();
    }

    function tableColumns(line) {
        const normalized = line.map((cell) => text(cell).replace(/\s+/g, ''));
        const columns = ['主播', '中控'].map((role) => {
            const find = (names, short) => normalized.findIndex((item, index) => names.some((name) => item.includes(name))
                || (item === short && (role === '主播' ? index < 8 : index >= 8)));
            const time = find([`${role}时间`, `${role}时段`], '时间');
            const person = find([`${role}人员`, `${role}姓名`], role);
            const duration = find([`${role}时长`], '时长');
            return { role, time, person, duration };
        }).filter(({ time, person, duration }) => [time, person, duration].every((index) => index >= 0));
        return columns.map((column) => {
            const end = columns.find((other) => other.time > column.duration)?.time ?? normalized.length;
            const amount = normalized.findIndex((item, index) => index > column.duration && index < end && ['时间段成交', '成交金额', 'GMV'].includes(item));
            return { ...column, amount };
        });
    }

    function summaryRows(workbook, sheetName, store) {
        const raw = sheetData(workbook, sheetName);
        const start = raw.slice(0, 30).findIndex((line) => tableColumns(line).length);
        if (start === -1) throw new Error(`工作表「${sheetName}」未找到主播或中控工时列`);
        const columns = tableColumns(raw[start]);
        const address = (row, col) => col < 0 ? '' : `${sheetName}!${XLSX.utils.encode_cell({ r: row, c: col })}`;
        const rows = [];
        let date = '';
        for (const [offset, line] of raw.slice(start + 1).entries()) {
            const rowIndex = start + offset + 1;
            if (/^(总和|合计|小计)$/.test(text(line[0]))) continue;
            date = dateValue(line[0], workbook.Workbook?.WBProps?.date1904) || date;
            for (const { role, time: timeColumn, person: personColumn, duration: durationColumn, amount: amountColumn } of columns) {
                if ([timeColumn, personColumn, durationColumn].every((col) => !text(line[col]))) continue;
                const rawTime = line[timeColumn];
                const rawPerson = line[personColumn];
                if (['总和', '合计', '小计', '休息', '公休'].includes(text(rawTime))
                    || ['总和', '合计', '小计', 'None'].includes(text(rawPerson))) continue;
                rows.push({
                    store, date, role, time: timeValue(rawTime), person: personValue(rawPerson),
                    amount: number(line[amountColumn]), amountCell: address(rowIndex, amountColumn)
                });
            }
        }
        return rows;
    }

    async function sourceTables(files, read, label) {
        const records = new Map();
        const errors = [];
        const entries = files instanceof Map ? [...files] : Object.entries(files ?? {});
        await Promise.all(entries.filter(([, entry]) => entry).map(async ([store, entry]) => {
            try {
                records.set(store, await read(entry.file ?? entry, entry.sheetName, store));
            } catch (error) {
                errors.push({ store, source: label, message: error.message });
            }
        }));
        return { records, errors: errors.sort((a, b) => orderName(a.store, b.store)) };
    }

    async function readSummary(file, sheetName, store) {
        const workbook = await performanceCalc.readWorkbook(file);
        if (sheetName) return summaryRows(workbook, sheetName, store);
        const sheet = workbook.SheetNames.find((name) => sheetData(workbook, name).slice(0, 30).some((line) => tableColumns(line).length));
        return summaryRows(workbook, sheet ?? workbook.SheetNames[0], store);
    }

    function keyOf(row, resolvePerson = personValue) {
        return JSON.stringify([row.store, row.date, row.role, timeValue(row.time), resolvePerson(row.person)]);
    }

    function fontSignal(color) {
        if (!color || color.auto) return '';
        const normalized = text(typeof color === 'string' ? color : color.argb ?? color.rgb).replace(/^#/, '').toUpperCase();
        if (/^(?:[0-9A-F]{2})?[0-9A-F]{6}$/.test(normalized)) {
            const rgb = normalized.slice(-6);
            return ['000000', '1F1F1F'].includes(rgb) ? '' : `#${rgb}`;
        }
        if (color.indexed != null) {
            const index = Number(color.indexed);
            if (index === 1 || index === 9) return '#FFFFFF';
            if (index >= 2 && index < 64 && index !== 8) return `索引 ${index}`;
        }
        if (color.theme != null) {
            const theme = Number(color.theme);
            if (theme === 0) return '#FFFFFF';
            if (theme >= 2) return `主题 ${theme}`;
        }
        return '';
    }

    async function shiftColors(file, sheetName, shifts) {
        if (!file) return { colors: new Map(), warning: '' };
        try {
            const workbook = new ExcelJS.Workbook();
            await workbook.xlsx.load(await file.arrayBuffer());
            const sheet = workbook.getWorksheet(sheetName);
            if (!sheet) throw new Error();
            const colors = new Map(shifts.filter((shift) => shift.cell).map(({ cell }) => [cell, fontSignal(sheet.getCell(cell).font?.color)]));
            return { colors, warning: '' };
        } catch {
            return { colors: new Map(), warning: '字体颜色读取失败，本次仅使用兼职前缀识别' };
        }
    }

    function summarizeMoney(rows, errors) {
        const totals = (source) => {
            const matched = source.filter((row) => row.amount !== null);
            return { totalAmount: matched.length ? round(matched.reduce((sum, row) => sum + row.amount, 0)) : null,
                matchedCount: matched.length, partialCount: source.filter((row) => row.partial).length, missingCount: source.length - matched.length,
                peopleCount: new Set(matched.map((row) => row.person)).size };
        };
        return { ...totals(rows), rows, errors,
            stores: [...groups(rows, (row) => row.store)].map(([store, source]) => ({ store, ...totals(source) })) };
    }

    function hourRefs(metrics, shift) {
        const refs = [];
        for (let elapsed = Math.floor(shift.startMinute / 60); elapsed * 60 < shift.endMinute; elapsed++) {
            const day = new Date(Date.parse(`${shift.date}T00:00:00Z`) + Math.floor(elapsed / 24) * 86400000);
            const date = day.toISOString().slice(0, 10);
            const hour = elapsed % 24;
            const entry = metrics.get(`${date}|${hour}`);
            if (entry) refs.push(...(entry.refs?.length ? entry.refs : [`${date} ${String(hour).padStart(2, '0')}:00`]));
        }
        return refs;
    }

    async function partTime({ shifts = [], scheduleFile, sheetName, hourly, generated }) {
        const [{ colors, warning }, detail, summary] = await Promise.all([
            shiftColors(scheduleFile, sheetName, shifts),
            sourceTables(hourly, async (file) => {
                const hours = await performanceCalc.readHourly(file, { requireCost: false });
                return new Map([...hours].filter(([, metric]) => metric.hasGMV));
            }, '千川小时明细'),
            sourceTables(generated, readSummary, '分店汇总表')
        ]);
        const classified = shifts.map((row) => ({ ...row, hours: hoursOf(row),
            person: personWithoutPrefix(row.person), hasPrefix: /^兼职/.test(text(row.person)), color: colors.get(row.cell) || '' }));
        const fullTime = new Set(classified.filter((row) => !row.hasPrefix && !row.color).map((row) => row.person));
        const signals = classified.filter((row) => row.person && (row.hasPrefix || row.color)).map((row) => ({ ...row,
            method: row.hasPrefix ? (row.color ? '前缀+颜色(按前缀计)' : '前缀') : '颜色', baseline: fullTime.has(row.person) }));
        const unique = new Map();
        for (const row of signals) {
            const key = keyOf(row);
            if (!unique.has(key) || (row.hasPrefix && !unique.get(key).hasPrefix)) unique.set(key, row);
        }
        const recognized = [...unique.values()];
        const recorded = duration(recognized.filter((row) => row.baseline));
        const unmatched = recognized.filter((row) => !row.baseline);
        const summaryRecords = groups([...summary.records.values()].flat(), (row) => keyOf(row, personWithoutPrefix));

        const hourlyRows = recorded.rows.map((row) => {
            const file = detail.records.get(row.store);
            if (!file) return { ...row, amount: null, refs: [], reason: '缺少可读取的千川明细' };
            const result = performanceCalc.shiftValue(file, row);
            const partial = result.minutesMatched > 0 && result.minutesMatched < row.endMinute - row.startMinute;
            return { ...row, amount: result.minutesMatched ? result.gmv : null, refs: hourRefs(file, row), partial,
                reason: result.minutesMatched ? (partial ? '部分时段缺少明细' : '') : '明细无对应时段' };
        });
        const summaryRows = recorded.rows.map((row) => {
            const matches = (summaryRecords.get(keyOf(row)) ?? []).filter((entry) => entry.amount !== null);
            return { ...row, amount: matches.length ? round(matches.reduce((sum, entry) => sum + entry.amount, 0)) : null,
                refs: matches.map((entry) => entry.amountCell),
                reason: matches.length ? '' : summary.records.has(row.store) ? '汇总表无匹配的班次金额' : '缺少可读取的分店汇总表' };
        });
        return { ...recorded, unmatched, warning,
            prefixHours: sumHours(recorded.rows.filter((row) => row.hasPrefix)),
            colorHours: sumHours(recorded.rows.filter((row) => !row.hasPrefix && row.color)),
            money: { hourly: summarizeMoney(hourlyRows, detail.errors), summary: summarizeMoney(summaryRows, summary.errors) } };
    }

    window.performanceAnalysis = { partTime };
})();
