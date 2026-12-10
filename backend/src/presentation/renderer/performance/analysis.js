(() => {
    'use strict';

    const text = (value) => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
    const round = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
    const orderName = (left, right) => left.localeCompare(right, 'zh-CN');
    const hoursOf = (row) => row.hours ?? (row.endMinute - row.startMinute) / 60;
    const dimensions = ['scheduleHours', 'generatedHours', 'manualHours'];
    const workbookType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

    function number(value) {
        const normalized = text(value).replace(/[,¥￥]/g, '');
        const result = normalized ? Number(normalized) : NaN;
        return Number.isFinite(result) ? result : null;
    }

    function durationValue(value) {
        const val = text(value);
        const decimal = number(val);
        if (decimal !== null) return decimal >= 0 ? decimal : null;
        const clock = /^(\d+):([0-5]?\d)(?::([0-5]?\d))?$/.exec(val);
        if (clock) return Number(clock[1]) + Number(clock[2]) / 60 + Number(clock[3] ?? 0) / 3600;
        const units = /^(?:(\d+(?:\.\d+)?)\s*(?:小时|时|h))?\s*(?:(\d+(?:\.\d+)?)\s*分(?:钟)?)?\s*(?:(\d+(?:\.\d+)?)\s*秒)?$/i.exec(val);
        return units && (units[1] || units[2] || units[3]) ? Number(units[1] ?? 0) + Number(units[2] ?? 0) / 60 + Number(units[3] ?? 0) / 3600 : null;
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

    function readDuration(workbook, sheetName = workbook.SheetNames[0]) {
        const raw = sheetData(workbook, sheetName);
        const labels = [['店铺', '店铺名称', '门店', '账号'], ['姓名', '人员', '主播', '员工'], ['时长', '直播时长', '工作时长', '工时', '小时']];
        for (const [index, line] of raw.slice(0, 30).entries()) {
            const names = line.map((cell) => text(cell).replace(/\s+/g, ''));
            const [shopColumn, nameColumn, hoursColumn] = labels.map((aliases) => {
                const exact = names.findIndex((label) => aliases.includes(label));
                if (exact >= 0) return exact;
                return aliases.map((alias) => names.findIndex((label) => label.includes(alias))).find((column) => column >= 0) ?? -1;
            });
            if ([shopColumn, nameColumn, hoursColumn].includes(-1)) continue;
            const roleColumn = names.findIndex((label) => ['角色', '岗位'].includes(label));
            const rows = raw.slice(index + 1).map((record, offset) => ({
                store: text(record[shopColumn]), person: text(record[nameColumn]), hours: durationValue(record[hoursColumn]),
                role: text(record[roleColumn]) || (names[nameColumn] === '主播' ? '主播' : ''),
                cell: XLSX.utils.encode_cell({ r: index + offset + 1, c: hoursColumn })
            })).filter((row) => row.hours !== null);
            if (rows.length) return duration(rows);
        }
        let shifts;
        try { shifts = performanceCalc.readSchedule(workbook, sheetName); } catch { shifts = []; }
        if (shifts.length) return duration(shifts);
        const sample = raw.find((line) => line.filter((cell) => typeof cell === 'string' && text(cell)).length >= 2);
        const headers = sample?.map(text).filter(Boolean).slice(0, 8).join('、');
        throw new Error(`工作表「${sheetName}」未识别到店铺、人员和时长。${headers ? `已找到 ${headers}。` : ''}请切换工作表。`);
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
                    store, date, role, time: timeValue(rawTime), person: personValue(rawPerson), hours: durationValue(line[durationColumn]),
                    amount: number(line[amountColumn]), rawTime, rawPerson, rawHours: line[durationColumn], sheetName,
                    timeCell: address(rowIndex, timeColumn), personCell: address(rowIndex, personColumn), cell: address(rowIndex, durationColumn),
                    amountCell: address(rowIndex, amountColumn), rowIndex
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

    function comparisonSums(rows) {
        const sums = Object.fromEntries(dimensions.map((key) => [key,
            rows.some((row) => row[key] !== null) ? round(rows.reduce((total, row) => total + (row[key] ?? 0), 0)) : null]));
        const difference = sums.generatedHours === null && sums.manualHours === null ? null : round((sums.generatedHours ?? 0) - (sums.manualHours ?? 0));
        const scheduleDifference = sums.generatedHours === null && sums.scheduleHours === null ? null : round((sums.generatedHours ?? 0) - (sums.scheduleHours ?? 0));
        return { ...sums, difference, scheduleDifference,
            hasSchedule: sums.scheduleHours !== null, hasGenerated: sums.generatedHours !== null, hasManual: sums.manualHours !== null,
            hasDifference: Math.abs(difference) > 0.01 || Math.abs(scheduleDifference) > 0.01,
            issueCount: rows.filter((row) => row.issues.length).length };
    }

    function pairShifts(automatic, manual) {
        const pairs = automatic.map((left) => ({ left, right: null }));
        const available = new Set(manual);
        const timeMatches = (a, b) => a.time && a.time === b.time;
        const personMatches = (a, b) => a.person && a.person === b.person;
        for (const matches of [(a, b) => timeMatches(a, b) && personMatches(a, b), timeMatches, personMatches]) {
            for (const pair of pairs) {
                if (pair.right) continue;
                const match = [...available].find((entry) => matches(pair.left, entry));
                if (!match) continue;
                pair.right = match;
                available.delete(match);
            }
        }
        return pairs.concat([...available].map((right) => ({ left: null, right })));
    }

    function matchReviewDifferences(rows) {
        for (const candidates of groups(rows, (row) => JSON.stringify([row.store, row.date, row.role])).values()) {
            const missing = candidates.filter((row) => row.issues.includes('人工缺失'));
            const extra = candidates.filter((row) => row.issues.includes('人工新增'));
            for (const { left, right } of pairShifts(missing, extra)) {
                if (!left || !right) continue;
                const label = left.time === right.time ? '人员不一致' : '时段不一致';
                left.issues.splice(left.issues.indexOf('人工缺失'), 1, label);
                right.issues.splice(right.issues.indexOf('人工新增'), 1, label);
            }
        }
    }

    function comparisonView(rows, errors = [], readyStores = []) {
        const people = [...groups(rows, ({ person, role }) => JSON.stringify([person, role]))].map(([, records]) => ({
            person: records[0].person, role: records[0].role, ...comparisonSums(records)
        })).sort((a, b) => orderName(a.person, b.person) || orderName(a.role, b.role));
        const stores = [...groups(rows, (row) => row.store)].map(([store, records]) => ({ store, ...comparisonSums(records) }));
        return { rows, people, stores, total: comparisonSums(rows), errors, readyStores };
    }

    async function compare({ shifts = [], generated, manual }) {
        const [auto, online] = await Promise.all([sourceTables(generated, readSummary, '千川'), sourceTables(manual, readSummary, '人工')]);
        const sources = [shifts, [...auto.records.values()].flat(), [...online.records.values()].flat()];
        const combined = new Map();
        sources.forEach((source, index) => {
            for (const [sourceOrder, entry] of source.entries()) {
                const key = keyOf(entry);
                if (!combined.has(key)) combined.set(key, [[], [], []]);
                combined.get(key)[index].push({ ...entry, sourceOrder });
            }
        });
        const rows = [...combined.values()].map((references) => {
            const [planned, automatic, uploaded] = references;
            const first = planned[0] ?? automatic[0] ?? uploaded[0];
            const { store, date, role } = first;
            const person = personValue(first.person);
            const time = timeValue(first.time) || text(first.rawTime);
            const [scheduleHours, generatedHours, manualHours] = references.map((items) => {
                const hours = items.map(hoursOf).filter(Number.isFinite);
                return hours.length ? round(hours.reduce((sum, value) => sum + value, 0)) : null;
            });
            const issues = [];
            if (!person || !time || !date || [...automatic, ...uploaded].some((row) => row.hours === null || !row.time)) issues.push('记录不完整');
            const comparable = auto.records.has(store) && online.records.has(store);
            if (comparable && !uploaded.length && automatic.length) issues.push('人工缺失');
            if (comparable && !automatic.length && uploaded.length) issues.push('人工新增');
            if (comparable && generatedHours !== null && manualHours !== null && Math.abs(round(generatedHours - manualHours)) > 0.01) issues.push('时长不一致');
            const difference = generatedHours !== null || manualHours !== null ? round((generatedHours ?? 0) - (manualHours ?? 0)) : null;
            const unavailable = [!auto.records.has(store) && '自动表', !online.records.has(store) && '人工表'].filter(Boolean);
            return { store, date, time, role, person, scheduleHours, generatedHours, manualHours, difference, issues, comparable,
                sourceStatus: unavailable.length ? `缺少可读取的${unavailable.join('、')}` : '',
                references: { schedule: planned, generated: automatic, manual: uploaded } };
        }).sort((a, b) => orderName(a.store, b.store) || a.date.localeCompare(b.date) || orderName(a.person, b.person) || a.time.localeCompare(b.time));
        matchReviewDifferences(rows);
        const readyStores = [...auto.records.keys()].filter((name) => online.records.has(name)).sort(orderName);
        return comparisonView(rows, [...auto.errors, ...online.errors], readyStores);
    }

    function filterComparison(model, { store, role, query, differencesOnly } = {}) {
        const search = text(query).toLowerCase();
        let rows = model.rows.filter((row) => (!store || store === 'all' || row.store === store)
            && (!role || role === 'all' || row.role === role) && (!search || row.person.toLowerCase().includes(search)));
        if (differencesOnly) {
            rows = [...groups(rows, (row) => JSON.stringify([row.person, row.role])).values()]
                .filter((records) => comparisonSums(records).hasDifference).flat();
        }
        return comparisonView(rows, model.errors.filter((error) => !store || store === 'all' || error.store === store), model.readyStores);
    }

    function outputWorkbook(filename, sheets) {
        const workbook = XLSX.utils.book_new();
        for (const { name, rows, marked = [], widths } of sheets) {
            const sheet = XLSX.utils.aoa_to_sheet(rows);
            if (widths) {
                sheet['!cols'] = widths.map((wch) => ({ wch }));
                const titleStyle = {
                    font: { bold: true, color: { rgb: 'FFFFFF' } },
                    fill: { patternType: 'solid', fgColor: { rgb: '2F75B5' } },
                    alignment: { horizontal: 'center', vertical: 'center', wrapText: true }
                };
                rows[0].forEach((_, column) => { sheet[XLSX.utils.encode_cell({ r: 0, c: column })].s = titleStyle; });
            }
            for (const [row, columns] of marked) {
                for (const column of columns) {
                    const address = XLSX.utils.encode_cell({ r: row, c: column });
                    sheet[address] ??= { t: 's', v: '' };
                    sheet[address].s = { fill: { patternType: 'solid', fgColor: { rgb: 'FFC7CE' } } };
                }
            }
            XLSX.utils.book_append_sheet(workbook, sheet, name.slice(0, 31));
        }
        return new File([XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })], filename, { type: workbookType });
    }

    function exportSource(rows, key) {
        return rows.flatMap((row) => row.references[key]).sort((a, b) => a.sourceOrder - b.sourceOrder);
    }

    function excelAddress(reference = '') {
        return reference.slice(reference.lastIndexOf('!') + 1);
    }

    function sourceCells(entry, durationOnly) {
        if (durationOnly) return excelAddress(entry.cell);
        return [entry.timeCell ?? entry.cell, entry.personCell ?? entry.cell, entry.cell].map(excelAddress).filter(Boolean).join('/');
    }

    function dashboardRefs(label, entries, durationOnly) {
        if (!entries?.length) return `${label} 无记录`;
        const locations = entries.map((entry) => `${entry.sheetName ? `[${entry.sheetName}] ` : ''}${sourceCells(entry, durationOnly)}`);
        if (locations.length === 1) return `${label}${locations[0].startsWith('[') ? '' : ' '}${locations[0]}`;
        return `${label} 多行汇总: ${locations.join('、')}（共${locations.length}条）`;
    }

    function workbookPerson(entry, key) {
        return key === 'schedule' ? entry.person.replace(/\([^()]*\)|（[^（）]*）/g, '').trim() : String(entry.rawPerson ?? '').trim();
    }

    function exportStoreNames(rows) {
        return [...new Set([...performanceCalc.stores, ...rows.map((row) => row.store)])];
    }

    function comparisonWorkbook(model, { store, review = false } = {}) {
        const { rows } = filterComparison(model, { store });
        if (review) return discrepancyWorkbook(rows);
        const headers = ['人员姓名', '岗位角色', '店铺', '排班表计划工时', '千川自动生成工时', '人工统计工时', '自动vs人工差额', '自动vs排班差额', '核验状态', '异常坐标'];
        const values = [headers];
        const sourceKeys = ['schedule', 'generated', 'manual'];
        for (const name of exportStoreNames(rows)) {
            for (const role of ['主播', '中控']) {
                const relevant = rows.filter((row) => row.store === name && row.role === role);
                const source = sourceKeys.map((key) => groups(exportSource(relevant, key).filter((entry) => workbookPerson(entry, key)
                    && Number.isFinite(hoursOf(entry))), (entry) => workbookPerson(entry, key)));
                const people = new Set(source.flatMap((entries) => Object.keys(Object.fromEntries(entries))));
                for (const person of people) {
                    const entries = source.map((table) => table.get(person));
                    const [scheduled, automatic, manual] = entries.map((shifts) => (shifts ?? []).reduce((sum, shift) => round(sum + hoursOf(shift)), 0));
                    const automaticManual = round(automatic - manual);
                    const automaticSchedule = round(automatic - scheduled);
                    const notes = [];
                    for (const [index, label, difference] of [[2, '人工', automaticManual], [0, '排班', automaticSchedule]]) {
                        if (Math.abs(difference) <= 0.01) continue;
                        const durationOnly = Boolean(entries[1] && entries[index]);
                        notes.push(`${dashboardRefs('自动', entries[1], durationOnly)} ↔ ${dashboardRefs(label, entries[index], durationOnly)}`);
                    }
                    values.push([person, role, name, scheduled, automatic, manual, automaticManual, automaticSchedule,
                        notes.length ? '存在工时偏差' : '三源完全一致', notes.join('; ')]);
                }
            }
        }
        const day = new Date().toISOString().slice(0, 10);
        return outputWorkbook(`三店三源工时对比看板_${day}.xlsx`, [{ name: '三源工时对比看板', rows: values }]);
    }

    function reviewUnits(rows, source) {
        return exportSource(rows, source).map((entry) => {
            const rawTime = String(entry.rawTime ?? '').trim();
            const rawPerson = String(entry.rawPerson ?? '').trim();
            const shift = rawTime.normalize('NFKC').replace(/[~—–至到]/g, '-').replace(/\s+/g, '');
            const times = shift.match(/(\d{1,2}):(\d{1,2})-(\d{1,2}):(\d{1,2})/);
            const time = times ? `${times[1].padStart(2, '0')}:${times[2].padStart(2, '0')}-${times[3].padStart(2, '0')}:${times[4].padStart(2, '0')}` : shift;
            const person = rawPerson.normalize('NFKC').replace(/\([^()]*\)/g, '').replace(/\s+/g, '').replace(/^(兼职|全职)[\-—–]*/, '');
            return { ...entry, rawTime, rawPerson, time, person };
        }).filter((entry) => entry.date && entry.time);
    }

    function reviewPairs(automatic, manual) {
        const bucket = (entry) => JSON.stringify([entry.date, entry.role]);
        const manualDays = groups(manual, bucket);
        const matched = new Set();
        const pairs = automatic.map((left) => {
            const matches = groups(manualDays.get(bucket(left)) ?? [], (entry) => entry.time);
            const sameTime = matches.get(left.time) ?? [];
            const right = (left.person && sameTime.find((entry) => entry.person === left.person && !matched.has(entry)))
                || sameTime.find((entry) => !matched.has(entry))
                || (left.person && [...matches.values()].flat().find((entry) => entry.person === left.person && !matched.has(entry))) || null;
            if (right) matched.add(right);
            return { left, right };
        });
        return pairs.concat(manual.filter((entry) => !matched.has(entry)).map((right) => ({ left: null, right })));
    }

    function discrepancyWorkbook(rows) {
        const headers = ['店铺', '日期', '角色', '自动时间', '自动人员', '自动时长', '人工时间', '人工人员', '人工时长', '异常类型', '异常说明', '自动坐标', '人工坐标'];
        const results = [headers];
        const marked = [];
        const counts = new Map();
        for (const store of exportStoreNames(rows)) {
            const comparable = rows.filter((row) => row.store === store && row.comparable);
            const automatic = reviewUnits(comparable, 'generated');
            const manual = reviewUnits(comparable, 'manual');
            for (const { left, right } of reviewPairs(automatic, manual)) {
                const { date, role } = left ?? right;
                const append = (type, detail, columns) => {
                    const values = (entry) => [entry?.rawTime ?? '', entry?.rawPerson ?? '', entry?.rawHours ?? ''];
                    const auto = left ? sourceCells(left, false) : '—';
                    const man = right ? sourceCells(right, false) : '—';
                    marked.push([results.length, columns]);
                    results.push([store, date, role, ...values(left), ...values(right), type, `${date} 自动 ${auto} ↔ 人工 ${man}（${detail}）`, auto, man]);
                    const key = JSON.stringify([store, type]);
                    counts.set(key, (counts.get(key) ?? 0) + 1);
                };
                if (!left) {
                    append('人工多出', '人工多出该时间段', [6, 7, 8]);
                    continue;
                }
                if (!right) {
                    append('人工缺失', '人工缺失该时间段', [3, 4, 5]);
                    continue;
                }
                if (left.time !== right.time) append('时间不一致', '时间不一致', [3, 6]);
                if (left.person && right.person && left.person !== right.person) append('人员不一致', '人员不一致', [4, 7]);
                if (left.hours === null && right.hours !== null) append('自动时长缺失', '自动时长缺失', [5, 8]);
                if (right.hours === null && left.hours !== null) append('人工时长缺失', '人工时长缺失', [5, 8]);
                if (left.hours !== null && right.hours !== null && Math.abs(left.hours - right.hours) > 0.01) {
                    const gap = round(left.hours - right.hours);
                    append('时长不一致', `时长不一致，差 ${gap > 0 ? '+' : ''}${gap}h`, [5, 8]);
                }
            }
        }
        if (results.length === 1) return null;
        const totals = [['店铺', '异常类型', '数量'], ...[...counts].map(([key, count]) => [...JSON.parse(key), count])];
        return outputWorkbook('审查汇总.xlsx', [
            { name: '审查结果', rows: results, marked, widths: [18, 12, 8, 12, 14, 9, 12, 14, 9, 12, 48, 16, 16] },
            { name: '汇总', rows: totals, widths: [18, 12, 8] }
        ]);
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

    window.performanceAnalysis = { duration, readDuration, compare, filterComparison, comparisonWorkbook, partTime };
})();
