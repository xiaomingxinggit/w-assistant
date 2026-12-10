(() => {
    'use strict';

    const panel = document.getElementById('performancePanel');
    if (!panel) return;

    const calc = window.performanceCalc;
    const analysis = window.performanceAnalysis;
    const stores = calc.stores;
    const get = (id) => panel.querySelector('#wp-' + id);
    const tabs = [...panel.querySelectorAll('.wp-tabs [role="tab"]')];
    const section = (name) => get(name);
    const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
    const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
    const sources = Object.fromEntries(['report', 'duration', 'compare', 'parttime'].map((name) => [name, {}]));
    const detailFiles = {};
    const manualFiles = {};
    const compareFiles = {};
    const charts = new Map();
    const resize = new ResizeObserver((entries) => {
        for (const { target } of entries) {
            if (target.clientWidth && target.clientHeight) charts.get(target)?.chart.resize();
        }
    });
    let active = 'report';
    let report;
    let reportRevision = 0;
    let pendingReport = false;
    let compareModel;
    let durationModel;
    let resolvedVersion = 0;
    let sourceOrder = 0;

    function node(tag, className, text) {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text != null) element.textContent = String(text).replace(/\u00b7/g, ' ');
        return element;
    }

    function status(view, text, error = false) {
        const element = get(view + '-status');
        element.textContent = String(text ?? '').replace(/\u00b7/g, ' ');
        element.toggleAttribute('data-error', error);
    }

    function download(file) {
        if (!file) return;
        const link = node('a');
        const url = URL.createObjectURL(file);
        link.href = url;
        link.download = file.name;
        panel.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function setFileLabel(input, file) {
        const label = input.closest('.wp-upload');
        const text = label?.querySelector('[data-wp-file-name]');
        if (!text) return;
        text.dataset.empty ||= text.textContent;
        text.textContent = file?.name || text.dataset.empty;
        label.dataset.selected = String(Boolean(file));
    }

    function bindFile(input, callback) {
        const handle = (file) => {
            if (!file) return;
            const name = file.name.toLowerCase();
            if (!input.accept.split(',').some((suffix) => name.endsWith(suffix))) {
                status(active, '请选择 ' + input.accept.replaceAll(',', '、') + ' 格式的文件。', true);
                return;
            }
            setFileLabel(input, file);
            callback(file);
        };
        input.addEventListener('change', () => handle(input.files[0]));
        const label = input.closest('.wp-upload');
        if (!label) return;
        label.addEventListener('dragover', (event) => event.preventDefault());
        label.addEventListener('drop', (event) => {
            event.preventDefault();
            input.value = '';
            handle(event.dataTransfer.files[0]);
        });
    }

    function fileCard(labelText, accept) {
        const label = node('label', 'wp-upload');
        const input = node('input');
        input.type = 'file';
        input.accept = accept;
        const filename = node('small', '', '尚未选择文件');
        filename.dataset.wpFileName = '';
        label.append(node('span', '', labelText), filename, input);
        return { label, input };
    }

    function setOptions(select, options, selected) {
        select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
        select.value = selected;
    }

    function preferredSheet(sheets, previous) {
        if (sheets.includes(previous)) return previous;
        const month = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' }).format(new Date());
        const [year, monthNumber] = month.split('-').slice(0, 2);
        return sheets.find((name) => {
            const candidate = name.replace(/\s+/g, '').match(/(?:^|\D)(\d{4}|\d{2})年?[-_/.]?(\d{1,2})(?:月|\D|$)/);
            return candidate && candidate[1].slice(-2) === year.slice(-2) && Number(candidate[2]) === Number(monthNumber);
        }) ?? sheets[0];
    }

    function setReportBusy(busy) {
        for (const button of get('report-form').querySelectorAll('button[type="submit"]')) button.disabled = busy;
    }

    function clearCharts(container) {
        for (const [element, entry] of charts) {
            if (!container.contains(element)) continue;
            resize.unobserve(element);
            entry.chart.dispose();
            charts.delete(element);
        }
        container.replaceChildren();
    }

    function syncCharts() {
        const style = getComputedStyle(panel);
        const color = (name) => style.getPropertyValue(name).trim();
        for (const [target, entry] of charts) {
            if (!target.clientWidth || !target.clientHeight) continue;
            const { chart, rows, keys, stack } = entry;
            chart.setOption({
                animation: !matchMedia('(prefers-reduced-motion: reduce)').matches,
                color: [color('--accent-blue'), color('--ratio-color'), color('--gpm-color')],
                textStyle: { color: color('--text-main'), fontFamily: color('--font-body') },
                tooltip: { trigger: 'axis', renderMode: 'richText', axisPointer: { type: 'shadow' }, valueFormatter: (value) => value == null ? '—' : number.format(value) + ' 小时' },
                legend: { top: 4, textStyle: { color: color('--text-muted') }, data: keys },
                grid: { top: 43, bottom: rows.length > 8 ? 74 : 51, left: 48, right: 19 },
                xAxis: {
                    type: 'category',
                    data: rows.map(({ name }) => name),
                    axisLabel: { color: color('--text-muted'), overflow: 'truncate', width: 78, rotate: rows.length > 5 ? 25 : 0 },
                    axisLine: { lineStyle: { color: color('--border-color') } }
                },
                yAxis: {
                    type: 'value',
                    axisLabel: { color: color('--text-muted') },
                    splitLine: { lineStyle: { color: color('--border-color') } }
                },
                dataZoom: rows.length > 8 ? [
                    { type: 'inside', startValue: 0, endValue: 7 },
                    { type: 'slider', height: 14, bottom: 4, startValue: 0, endValue: 7, textStyle: { color: color('--text-muted') } }
                ] : [],
                series: keys.map((name, index) => ({
                    name, type: 'bar', stack: stack ? '时长' : undefined, barMaxWidth: 34,
                    data: rows.map((row) => row.values[index] ?? null)
                }))
            }, { lazyUpdate: true, replaceMerge: ['series', 'dataZoom'] });
            chart.resize();
        }
    }

    function addChart(container, heading, rows, keys, stack = false) {
        if (!rows.length) return;
        const card = node('section', 'wp-subcard wp-chart-card');
        const viewport = node('div', 'wp-chart');
        viewport.setAttribute('role', 'img');
        viewport.setAttribute('aria-label', heading);
        card.append(node('h3', '', heading), viewport);
        container.append(card);
        const entry = { chart: window.echarts.init(viewport), rows, keys, stack, card };
        charts.set(viewport, entry);
        resize.observe(viewport);
        return entry;
    }

    function metricCards(container, values) {
        container.replaceChildren(...values.map(([label, value]) => {
            const card = node('div', 'wp-metric');
            card.append(node('span', 'wp-muted', label), node('strong', '', value));
            return card;
        }));
    }

    function table(columns, records) {
        const wrap = node('div', 'wp-table-wrap');
        const tableEl = node('table', 'wp-table');
        const head = tableEl.createTHead().insertRow();
        for (const label of columns) {
            const cell = node('th', '', label);
            cell.scope = 'col';
            head.append(cell);
        }
        const body = tableEl.createTBody();
        for (const { values, diff } of records) {
            const row = body.insertRow();
            if (diff) row.dataset.diff = 'true';
            for (const value of values) row.insertCell().textContent = String(value ?? '—').replace(/\u00b7/g, ' ');
        }
        wrap.append(tableEl);
        wrap.tabIndex = 0;
        return wrap;
    }

    function detailTable(label, columns, records) {
        const disclosure = node('details', 'wp-disclosure wp-subcard');
        disclosure.append(node('summary', '', label), table(columns, records));
        return disclosure;
    }

    function reportLog(entries) {
        get('run-log').replaceChildren(...entries.map((entry) => node('li', '', entry)));
        get('log-count').textContent = entries.length + ' 条';
    }

    function fileAction(text, file) {
        const button = node('button', '', text);
        button.type = 'button';
        button.disabled = !file;
        button.addEventListener('click', () => download(file));
        return button;
    }

    function fileRow(title, subtitle, files) {
        const row = node('div', 'wp-vault-row wp-row');
        const copy = node('div');
        copy.append(node('h3', '', title), node('small', '', subtitle));
        row.append(copy);
        const actions = node('div', 'wp-actions');
        actions.append(...files.map(([label, file]) => fileAction(label, file)));
        row.append(actions);
        return row;
    }

    function renderVault() {
        get('vault-count').textContent = Object.keys(detailFiles).length + ' / ' + stores.length;
        get('vault-results').replaceChildren(
            fileRow('直播间业绩汇总', report?.totalFile?.name ?? '尚未生成汇总表', [['下载', report?.totalFile]]),
            ...stores.map((store) => fileRow(
                store, detailFiles[store]?.name ?? '尚未选择明细',
                [['原始表', detailFiles[store]], ['结果表', report?.storeFiles?.[store]]]
            ))
        );
    }

    function invalidateReport() {
        reportRevision++;
        report = null;
        renderVault();
        reportLog([]);
    }

    function setupSource(view, input, select, field) {
        const state = sources[view];
        bindFile(input, async (file) => {
            const version = (state.version ?? 0) + 1;
            const previous = state.sheet;
            Object.assign(state, { version, file, workbook: null, sheet: '' });
            setOptions(select, [], '');
            select.disabled = true;
            if (view === 'report') invalidateReport();
            status(view, '正在读取 ' + file.name + '…');
            try {
                const workbook = await calc.readWorkbook(file);
                if (version !== state.version) return;
                const sheets = workbook.SheetNames;
                if (!sheets.length) throw new Error('工作簿没有可读取的工作表。');
                state.workbook = workbook;
                state.sheet = preferredSheet(sheets, previous);
                state.order = ++sourceOrder;
                setOptions(select, sheets.map((name) => [name, name]), state.sheet);
                select.disabled = false;
                if (field) field.hidden = false;
                if (view === 'report') {
                    status(view, '已选择排班表。请选择千川小时级明细。');
                } else {
                    void refresh(view);
                }
            } catch (error) {
                if (version === state.version) status(view, error.message, true);
            }
        });
        select.addEventListener('change', () => {
            state.sheet = select.value;
            state.order = ++sourceOrder;
            if (view === 'report') invalidateReport();
            else void refresh(view);
        });
    }

    function sourceFor(view) {
        if (sources[view].file) return sources[view];
        const duration = sources.duration;
        if (view === 'parttime' && duration.workbook && (!sources.report.workbook || duration.order > (sources.report.order || 0))) {
            try {
                if (calc.readSchedule(duration.workbook, duration.sheet).length) return duration;
            } catch {
                // 时长页也支持不含班次坐标的工时表。
            }
        }
        return sources.report;
    }

    function shiftsFor(view) {
        const input = sourceFor(view);
        return input.workbook && input.sheet ? calc.readSchedule(input.workbook, input.sheet) : [];
    }

    for (const [index, store] of stores.entries()) {
        const hourly = fileCard(store, '.xlsx,.xls,.csv');
        get('detail-files').append(hourly.label);
        bindFile(hourly.input, (file) => {
            detailFiles[store] = file;
            invalidateReport();
            status('report', '已选择 ' + store + ' 的小时明细。');
        });

        const automatic = fileCard(store, '.xlsx,.xls');
        get('compare-auto-files').append(automatic.label);
        bindFile(automatic.input, (file) => {
            compareFiles[store] = file;
            void refresh('compare');
        });

        const manual = fileCard(store, '.xlsx,.xls');
        const field = node('label', 'wp-field');
        field.textContent = '工作表';
        field.hidden = true;
        const select = node('select');
        select.setAttribute('aria-label', store + ' 人工表工作表');
        field.append(select);
        const row = node('div', 'wp-source-file');
        row.append(manual.label, field);
        get('compare-manual-files').append(row);
        bindFile(manual.input, async (file) => {
            const previous = manualFiles[store]?.sheetName;
            const item = { file, sheetName: '' };
            manualFiles[store] = item;
            field.hidden = true;
            try {
                const workbook = await calc.readWorkbook(file);
                if (manualFiles[store] !== item) return;
                const sheets = workbook.SheetNames;
                if (!sheets.length) throw new Error('没有可读取的工作表。');
                item.sheetName = preferredSheet(sheets, previous);
                setOptions(select, sheets.map((name) => [name, name]), item.sheetName);
                field.hidden = false;
                void refresh('compare');
            } catch (error) {
                if (manualFiles[store] !== item) return;
                delete manualFiles[store];
                status('compare', stores[index] + ' ' + error.message, true);
            }
        });
        select.addEventListener('change', () => {
            manualFiles[store].sheetName = select.value;
            void refresh('compare');
        });
    }

    setupSource('report', get('schedule-file'), get('schedule-sheet'));
    setupSource('duration', get('duration-file'), get('duration-sheet'), get('duration-sheet-field'));
    setupSource('parttime', get('parttime-file'), get('parttime-sheet'), get('parttime-sheet-field'));
    setupSource('compare', get('compare-schedule'), get('compare-schedule-sheet'), get('compare-schedule-field'));
    renderVault();

    get('reset').addEventListener('click', () => {
        const source = sources.report;
        Object.assign(source, { version: (source.version ?? 0) + 1, workbook: null, file: null, sheet: '', order: 0 });
        for (const store of stores) delete detailFiles[store];
        for (const input of get('report-form').querySelectorAll('input[type="file"]')) {
            input.value = '';
            setFileLabel(input, null);
        }
        setOptions(get('schedule-sheet'), [['', '请选择排班表']], '');
        get('schedule-sheet').disabled = true;
        invalidateReport();
        status('report', '已清空文件选择。');
    });

    get('report-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        if (pendingReport) return;
        const input = sources.report;
        if (!input.workbook || !input.sheet || !Object.keys(detailFiles).length) {
            status('report', '请先选择排班表和至少一家店铺的小时明细。', true);
            return;
        }
        const split = panel.querySelector('[name="wp-report-mode"]:checked').value === 'stores';
        const downloads = event.submitter?.value === 'download';
        const version = reportRevision;
        pendingReport = true;
        setReportBusy(true);
        status('report', '正在生成业绩表…');
        try {
            const result = await calc.createReports({
                workbook: input.workbook, sheetName: input.sheet, details: { ...detailFiles }, includeEmptyStores: split && downloads
            });
            if (version !== reportRevision) return;
            report = result;
            renderVault();
            const generated = Object.values(result.storeFiles || {}).filter(Boolean);
            reportLog([result.totalFile, ...generated].filter(Boolean).map((file) => '已生成 ' + file.name));
            status('report', '业绩表已生成。');
            if (downloads) {
                if (split) generated.forEach(download);
                else download(result.totalFile);
            }
        } catch (error) {
            if (version === reportRevision) {
                status('report', error.message, true);
                reportLog([error.message]);
                get('log-drawer').open = true;
            }
        } finally {
            pendingReport = false;
            setReportBusy(false);
        }
    });

    const elapsed = (hours) => hours == null ? '—' : number.format(hours) + ' 小时';
    function peopleChart(container, heading, people, filterable = false) {
        const keys = people.some((person) => person.otherHours) ? ['主播', '中控', '其他'] : ['主播', '中控'];
        const rows = (role) => people.filter((person) => !role || person[role] > 0).map((person) => ({
            name: person.person,
            values: role ? [person[role]] : [person.anchorHours, person.controllerHours, person.otherHours]
        }));
        const entry = addChart(container, heading, rows(''), keys, true);
        if (!filterable || !entry) return;
        const filters = node('div', 'wp-actions wp-chart-filters');
        filters.setAttribute('role', 'group');
        filters.setAttribute('aria-label', heading + ' 人员筛选');
        for (const [label, role, series] of [['全部人员', '', keys], ['仅主播', 'anchorHours', ['主播']],
            ['仅中控', 'controllerHours', ['中控']]]) {
            const button = node('button', '', label);
            button.type = 'button';
            button.setAttribute('aria-pressed', String(!role));
            button.addEventListener('click', () => {
                for (const option of filters.children) option.setAttribute('aria-pressed', String(option === button));
                entry.rows = rows(role);
                entry.keys = series;
                syncCharts();
            });
            filters.append(button);
        }
        entry.card.insertBefore(filters, entry.card.lastElementChild);
    }

    function renderDuration() {
        const container = get('duration-content');
        clearCharts(container);
        const model = durationModel;
        const mode = panel.querySelector('[name="wp-duration-mode"]:checked').value;
        if (mode === 'store-compare' || mode === 'total-compare') {
            container.append(node('p', 'wp-message', mode === 'store-compare' ? '分店时长对比待开发。' : '总时长对比待开发。'));
            return;
        }
        if (!model) {
            metricCards(get('duration-metrics'), []);
            return;
        }
        metricCards(get('duration-metrics'), [
            ['合计工时', elapsed(model.totalHours)], ['人员', model.people.length], ['店铺', model.stores.length]
        ]);
        const groups = mode === 'stores'
            ? model.stores : [{ store: '全员跨店工时', people: model.people }];
        for (const group of groups) {
            peopleChart(container, group.store, group.people, groups === model.stores);
            container.append(detailTable(group.store + ' 明细', ['人员', '主播', '中控', '合计', '班次'], group.people.map((person) => ({
                values: [person.person, elapsed(person.anchorHours), elapsed(person.controllerHours), elapsed(person.totalHours), person.shiftCount]
            }))));
        }
        syncCharts();
    }

    const compareInputs = ['compare-store', 'compare-role', 'compare-search', 'compare-different'];
    const compareFilter = () => ({
        store: get('compare-store').value, role: get('compare-role').value,
        query: get('compare-search').value, differencesOnly: get('compare-different').checked
    });
    setOptions(get('compare-store'), [['', '全店跨店汇总'], ...stores.map((store) => [store, store])], '');
    compareInputs.forEach((key) => get(key).addEventListener(key === 'compare-search' ? 'input' : 'change', renderComparison));

    function renderComparison() {
        const container = get('compare-content');
        clearCharts(container);
        if (!compareModel) {
            metricCards(get('compare-metrics'), []);
            return;
        }
        const filter = compareFilter();
        const view = analysis.filterComparison(compareModel, filter);
        const { total } = analysis.filterComparison(compareModel, { store: filter.store, role: filter.role });
        metricCards(get('compare-metrics'), [
            ['排班工时', elapsed(total.scheduleHours)], ['千川工时', elapsed(total.generatedHours)],
            ['人工工时', elapsed(total.manualHours)], ['千川与人工差额', elapsed(total.difference)],
            ['千川与排班差额', elapsed(total.scheduleDifference)]
        ]);
        const shiftsByPerson = new Map();
        for (const row of view.rows) {
            const key = JSON.stringify([row.person, row.role]);
            if (!shiftsByPerson.has(key)) shiftsByPerson.set(key, []);
            shiftsByPerson.get(key).push(row);
        }
        const people = view.people.map((person) => {
            const shifts = shiftsByPerson.get(JSON.stringify([person.person, person.role]));
            const diff = person.hasDifference;
            const missing = [...new Set(shifts.map((shift) => shift.sourceStatus).filter(Boolean))].join(' / ');
            const references = ['schedule', 'generated', 'manual'].map((source, index) => {
                const cells = new Set(shifts.flatMap((shift) => shift.references[source]
                    .map((reference) => reference.cell || reference.timeCell).filter(Boolean)));
                return cells.size ? ['排班', '千川', '人工'][index] + ' ' + [...cells].join('、') : '';
            }).filter(Boolean).join(' / ');
            const values = [person.person, person.role, filter.store || '全店跨店',
                elapsed(person.scheduleHours), elapsed(person.generatedHours), elapsed(person.manualHours),
                elapsed(person.difference), elapsed(person.scheduleDifference), missing || (diff ? '存在工时偏差' : '一致'), references];
            return { person, shifts, diff, values };
        });
        people.sort((left, right) => {
            const highest = ({ person }) => Math.max(person.scheduleHours ?? 0, person.generatedHours ?? 0, person.manualHours ?? 0);
            return highest(right) - highest(left);
        });
        const records = people.map(({ diff, values }) => ({ diff, values }));
        if (records.length) {
            const chartRows = people.map(({ person }) => ({
                name: person.person + (person.role ? ' ' + person.role : ''),
                values: [person.scheduleHours, person.generatedHours, person.manualHours]
            }));
            addChart(container, '人员工时对账', chartRows, ['排班工时', '千川工时', '人工工时']);
            container.append(table(['人员', '角色', '店铺', '排班', '千川', '人工', '千川 − 人工', '千川 − 排班', '核验', '来源坐标'], records));
            const details = people.flatMap(({ shifts }) => shifts.map((row) => ({
                diff: Boolean(row.difference || row.issues.length),
                values: [row.store, row.date, row.role, row.person, row.time, elapsed(row.scheduleHours),
                    elapsed(row.generatedHours), elapsed(row.manualHours), row.issues.join('、') || row.sourceStatus]
            })));
            container.append(detailTable('逐班次明细', ['店铺', '日期', '角色', '人员', '班次', '排班', '千川', '人工', '异常'], details));
        }
        const errors = view.errors.map(({ store, source, message }) => store + ' ' + source + ' ' + message);
        status('compare', errors.length ? errors.join('；') :
            records.length ? '已核对 ' + records.length + ' 条记录。' : '暂无符合条件的记录。', Boolean(errors.length));
        get('compare-export').disabled = !records.length;
        get('compare-audit').disabled = !compareModel.readyStores.length;
        syncCharts();
    }

    for (const [button, review] of [['compare-export', false], ['compare-audit', true]]) {
        get(button).addEventListener('click', async () => {
            try {
                const file = await analysis.comparisonWorkbook(compareModel, { review });
                if (file) download(file);
                else status('compare', review ? '暂无异常数据。' : '暂无可导出的记录。');
            } catch (error) {
                status('compare', error.message, true);
            }
        });
    }

    function renderPartTime(model) {
        const container = get('parttime-content');
        const amounts = get('parttime-amounts');
        clearCharts(container);
        amounts.replaceChildren();
        if (!model) {
            metricCards(get('parttime-metrics'), []);
            return;
        }
        metricCards(get('parttime-metrics'), [
            ['兼职总工时', elapsed(model.totalHours)], ['前缀识别', elapsed(model.prefixHours)],
            ['颜色识别', elapsed(model.colorHours)], ['涉及人员', model.people.length], ['涉及店铺', model.stores.length],
            ['未匹配全职', model.unmatched.length]
        ]);
        for (const [key, heading] of [['hourly', '千川小时级成交'], ['summary', '分店汇总表成交']]) {
            const result = model.money?.[key];
            if (!result) continue;
            const card = node('section', 'wp-subcard wp-view-content');
            card.append(node('h3', '', heading), node('strong', '', result.totalAmount == null ? '—' : money.format(result.totalAmount)),
                node('span', 'wp-muted', result.matchedCount + ' 条匹配 ' + result.partialCount + ' 条部分匹配'));
            if (!result.matchedCount) card.append(node('p', 'wp-muted', '暂无可匹配的成交金额。'));
            for (const { store, message } of result.errors) card.append(node('p', 'wp-muted', store + ' ' + message));
            if (result.stores.length) {
                card.append(table(['店铺', '成交额', '匹配班次'], result.stores.map((store) => ({
                    values: [store.store, store.totalAmount == null ? '—' : money.format(store.totalAmount), store.matchedCount]
                }))));
            }
            if (result.rows.length) {
                card.append(detailTable('成交明细', ['店铺', '人员', '日期', '班次', '成交额', '匹配', '来源'], result.rows.map((row) => ({
                    values: [row.store, row.person, row.date, row.time, row.amount == null ? '—' : money.format(row.amount),
                        row.reason || '已匹配', row.refs.join('、')]
                }))));
            }
            amounts.append(card);
        }
        if (model.people.length) {
            peopleChart(container, '全员兼职工时', model.people);
            for (const store of model.stores) peopleChart(container, store.store + ' 兼职工时', store.people);
        }
        if (model.rows.length) {
            container.append(table(['店铺', '日期', '角色', '人员', '班次', '工时', '识别方式', '字体颜色', '原始文本', '坐标'], model.rows.map((row) => ({
                values: [row.store, row.date, row.role, row.person, row.time, elapsed(row.hours), row.method, row.color, row.rawShift, row.cell]
            }))));
        }
        if (model.unmatched.length) {
            container.append(detailTable('未匹配到全职基准的班次', ['店铺', '人员', '日期', '班次', '坐标'], model.unmatched.map((row) => ({
                values: [row.store, row.person, row.date, row.time, row.cell]
            }))));
        }
        syncCharts();
    }

    async function refresh(view) {
        if (active !== view || view === 'report') return;
        const version = ++resolvedVersion;
        const input = sourceFor(view);
        if (view === 'duration' && !input.workbook) {
            durationModel = null;
            renderDuration();
            status(view, '请选择排班表文件。');
            return;
        }
        if (view === 'parttime' && !input.workbook) {
            renderPartTime(null);
            status(view, '请选择排班表文件。');
            return;
        }
        status(view, '正在读取文件…');
        try {
            const generated = { ...report?.storeFiles, ...compareFiles };
            if (view === 'duration') {
                durationModel = analysis.readDuration(input.workbook, input.sheet);
                renderDuration();
                status(view, input.file.name + ' / ' + input.sheet);
            } else if (view === 'compare') {
                const model = await analysis.compare({ shifts: shiftsFor(view), generated, manual: manualFiles });
                if (version !== resolvedVersion || active !== view) return;
                compareModel = model;
                renderComparison();
            } else {
                const model = await analysis.partTime({
                    shifts: shiftsFor(view), scheduleFile: input.file, sheetName: input.sheet, hourly: detailFiles, generated
                });
                if (version !== resolvedVersion || active !== view) return;
                renderPartTime(model);
                status(view, model.warning || input.file.name + ' / ' + input.sheet, Boolean(model.warning));
            }
        } catch (error) {
            if (version === resolvedVersion && active === view) status(view, error.message, true);
        }
    }

    panel.querySelectorAll('[name="wp-duration-mode"]').forEach((input) => input.addEventListener('change', renderDuration));

    function selectTab(tab) {
        for (const candidate of tabs) {
            const selected = tab === candidate;
            candidate.setAttribute('aria-selected', String(selected));
            candidate.tabIndex = selected ? 0 : -1;
            panel.querySelector('#' + candidate.getAttribute('aria-controls')).hidden = !selected;
        }
        active = tab.getAttribute('aria-controls').slice(3);
        resolvedVersion++;
        void refresh(active);
    }

    for (const [index, tab] of tabs.entries()) {
        tab.addEventListener('click', () => selectTab(tab));
        tab.addEventListener('keydown', (event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const offset = event.key === 'ArrowRight' ? 1 : -1;
            const position = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
                (index + offset + tabs.length) % tabs.length;
            selectTab(tabs[position]);
            tabs[position].focus();
        });
    }

    window.addEventListener('performance:show', () => requestAnimationFrame(syncCharts));
    new MutationObserver(syncCharts).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
})();
