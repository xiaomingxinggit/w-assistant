(() => {
    'use strict';

    const panel = document.getElementById('performancePanel');
    if (!panel) return;

    const calc = window.performanceCalc;
    const analysis = window.performanceAnalysis;
    const stores = calc.stores;
    const get = (id) => panel.querySelector('#wp-' + id);
    const tabs = [...panel.querySelectorAll('.wp-tabs [role="tab"]')];
    const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
    const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
    const sources = { report: {}, parttime: {} };
    let rosterTask;
    let requestedRoster;
    const detailFiles = {};
    const manualDetailFiles = new Map();
    const syncedDetailFiles = new Map();
    const clearedSyncedVersions = new Map();
    const detailInputs = new Map();
    let syncedPeriod;
    let rosterPeriod;
    let syncingDetails = false;
    let refreshAfterSync = false;
    let clearRevision = 0;
    let reportStatusRevision = 0;
    let statusBeforeSyncError;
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
    let resolvedVersion = 0;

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
        if (view === 'report') {
            reportStatusRevision++;
            statusBeforeSyncError = undefined;
        }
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

    function setFileLabel(input, file, synced = false) {
        const label = input.closest('.wp-upload');
        const text = label?.querySelector('[data-wp-file-name]');
        if (!text) return;
        text.dataset.empty ||= text.textContent;
        text.textContent = file ? (synced ? '已同步 ' : '') + file.name.replace(/\u00b7/g, ' ') : text.dataset.empty;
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
        select.replaceChildren(...options.map(([value, label]) => new Option(label.replace(/\u00b7/g, ' '), value)));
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
            const { chart, rows, keys } = entry;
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
                    name, type: 'bar', stack: '时长', barMaxWidth: 34,
                    data: rows.map((row) => row.values[index] ?? null)
                }))
            }, { lazyUpdate: true, replaceMerge: ['series', 'dataZoom'] });
            chart.resize();
        }
    }

    function peopleChart(container, heading, people) {
        if (!people.length) return;
        const keys = people.some((person) => person.otherHours) ? ['主播', '中控', '其他'] : ['主播', '中控'];
        const rows = people.map((person) => ({
            name: person.person,
            values: [person.anchorHours, person.controllerHours, person.otherHours]
        }));
        const card = node('section', 'wp-subcard wp-chart-card');
        const viewport = node('div', 'wp-chart');
        viewport.setAttribute('role', 'img');
        viewport.setAttribute('aria-label', heading);
        card.append(node('h3', '', heading), viewport);
        container.append(card);
        charts.set(viewport, { chart: window.echarts.init(viewport), rows, keys });
        resize.observe(viewport);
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
        for (const { values } of records) {
            const row = body.insertRow();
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
                store, detailFiles[store] ? (manualDetailFiles.has(store) ? '手动上传 ' : '已同步 ') + detailFiles[store].name : '尚未选择明细',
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

    function syncedVersion(period, snapshot) {
        return JSON.stringify([snapshot.shop, snapshot.date, period.key, snapshot.collectedAt]);
    }

    function ignoreCurrentSyncedVersions() {
        clearedSyncedVersions.clear();
        if (!syncedPeriod) return;
        for (const [store, snapshot] of Object.entries(syncedPeriod.byStore)) {
            clearedSyncedVersions.set(store, syncedVersion(syncedPeriod, snapshot));
        }
    }

    function applyDetails() {
        let changed = false;
        for (const store of stores) {
            const snapshot = syncedPeriod?.byStore[store];
            const version = snapshot && syncedVersion(syncedPeriod, snapshot);
            const manual = manualDetailFiles.get(store);
            let file = manual;
            if (!file && snapshot && version !== clearedSyncedVersions.get(store)) {
                // 同版本复用同一文件，刷新时保留已有的计算结果。
                const cached = syncedDetailFiles.get(store);
                if (cached?.version === version) {
                    file = cached.file;
                } else {
                    file = calc.syncedDetailFile(snapshot);
                    syncedDetailFiles.set(store, { version, file });
                }
            }
            if (detailFiles[store] === file) continue;
            changed = true;
            if (file) detailFiles[store] = file;
            else delete detailFiles[store];
            setFileLabel(detailInputs.get(store), file, !manual);
        }
        if (changed) invalidateReport();
        return changed;
    }

    async function loadSyncedDetails() {
        if (syncingDetails) return;
        const requestedStatus = reportStatusRevision;
        const requestedClear = clearRevision;
        const reportStatus = get('report-status');
        syncingDetails = true;
        try {
            const response = await fetch('/api/qianchuan/live-performance', { cache: 'no-store' });
            if (!response.ok) throw new Error('读取同步归档失败');
            const { snapshots } = await response.json();
            if (!Array.isArray(snapshots)) throw new Error('同步归档格式异常');
            const periods = calc.groupSyncedDetails(snapshots);
            syncedPeriod = rosterPeriod ? periods.find(period => period.key === rosterPeriod) : periods[0];
            if (requestedClear !== clearRevision) ignoreCurrentSyncedVersions();
            const changed = applyDetails();
            if (changed && active === 'parttime') void refreshPartTime();
            const mayUpdate = requestedStatus === reportStatusRevision && !pendingReport &&
                (!reportStatus.hasAttribute('data-error') || statusBeforeSyncError !== undefined);
            if (changed && mayUpdate) {
                status('report', Object.keys(detailFiles).length ? '已更新用于计算的小时明细。' : '当前没有可用于计算的小时明细。');
            } else if (statusBeforeSyncError !== undefined) {
                status('report', statusBeforeSyncError);
            }
        } catch {
            if (requestedStatus === reportStatusRevision && !pendingReport && !reportStatus.hasAttribute('data-error')) {
                const previous = reportStatus.textContent;
                status('report', '读取已同步的明细失败，可手动上传或切回页面重试。', true);
                statusBeforeSyncError = previous;
            }
        } finally {
            syncingDetails = false;
            if (refreshAfterSync) {
                refreshAfterSync = false;
                void loadSyncedDetails();
            }
        }
    }

    function refreshVisibleDetails() {
        if (active === 'report' && !panel.hidden && !document.getElementById('performanceWorkspace')?.hidden &&
            document.visibilityState === 'visible') {
            void loadSyncedDetails();
        }
    }

    function manualRoster(state) {
        window.dispatchEvent(new CustomEvent('performance:manual-roster', { detail: { id: rosterTask?.id, state } }));
    }

    function checkManualSheet() {
        const source = sources.report;
        if (source.manualTask !== rosterTask?.id || rosterTask?.roster !== 'pending' || rosterTask.state !== 'paused' || !source.validSheets) return;
        const valid = source.validSheets.includes(source.sheet);
        manualRoster(valid ? 'ready' : 'invalid');
        status('report', valid ? '已选择排班表，可继续采集千川。' : '该工作表没有采集区间内的主播班次。', !valid);
    }

    function showSheets(select, state) {
        setOptions(select, state.workbook.SheetNames.map(name => [name, name]), state.sheet);
        select.disabled = false;
    }

    async function loadSyncedRoster(task) {
        const state = sources.report;
        const newSource = task.id !== rosterTask?.id || task.roster !== rosterTask?.roster;
        if (task.roster === 'pending' && task.state === 'running' && rosterTask?.state === 'paused') {
            // 重试沿用同一任务编号，清空手动文件后仍要接收这次新下载的排班。
            requestedRoster = undefined;
        }
        rosterTask = task;
        if (newSource && (task.roster === 'synced' || task.roster === 'manual')) {
            const key = task.job.startDate + '/' + task.job.endDate;
            if (key !== rosterPeriod) {
                rosterPeriod = key;
                if (syncedPeriod?.key !== key) {
                    syncedPeriod = undefined;
                    applyDetails();
                    if (syncingDetails) refreshAfterSync = true;
                    else void loadSyncedDetails();
                }
            }
        }
        if (task.roster === 'pending' || task.roster === 'manual') return;
        // 手选和清空锁定整个任务，自动读取则跟随该任务再次校验后的原件版本。
        if (task.roster === 'synced' && requestedRoster === task.id) return;
        const key = task.roster === 'synced' ? task.id + '/' + task.rosterVersion : 'saved';
        if (requestedRoster === key || (key === 'saved' && (state.file || clearRevision))) return;
        requestedRoster = key;
        const version = state.version;
        const current = () => requestedRoster === key && state.version === version && !['pending', 'manual'].includes(rosterTask.roster);
        try {
            const response = await fetch('/api/qianchuan/collection/schedule', { cache: 'no-store' });
            if ((response.status === 204 || response.status === 404) && key === 'saved') return;
            if (!response.ok || response.status === 204) throw new Error();
            const file = new File([await response.arrayBuffer()], '全新直播间排班表.xlsx', { type: response.headers.get('Content-Type') });
            if (!current()) return;
            const workbook = await calc.readWorkbook(file);
            if (!current()) return;
            const sheet = decodeURIComponent(response.headers.get('X-Roster-Sheet') || '');
            if (!workbook.SheetNames.includes(sheet)) throw new Error();
            Object.assign(state, { file, workbook, sheet, version: (version ?? 0) + 1, validSheets: null });
            const input = get('schedule-file');
            input.value = '';
            setFileLabel(input, file, true);
            showSheets(get('schedule-sheet'), state);
            invalidateReport();
            status('report', '已同步钉钉排班表。');
            if (!sources.parttime.file) void refreshPartTime();
        } catch {
            if (!current()) return;
            requestedRoster = undefined;
            status('report', '读取钉钉排班表失败，可手动上传或切回页面重试。', true);
        }
    }

    function setupSource(view, input, select, field) {
        const state = sources[view];
        bindFile(input, async (file) => {
            const version = (state.version ?? 0) + 1;
            const previous = state.sheet;
            const fallback = view === 'report' && rosterTask?.roster === 'pending' && rosterTask.state === 'paused';
            Object.assign(state, { version, file, workbook: null, sheet: '', validSheets: null, manualTask: fallback ? rosterTask.id : null });
            if (view === 'report' && rosterTask?.id && !fallback) requestedRoster = rosterTask.id;
            if (fallback) manualRoster('reading');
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
                if (fallback && state.manualTask === rosterTask.id) {
                    state.validSheets = calc.rosterSheets(workbook, rosterTask.job).sheets;
                    state.sheet = state.validSheets[0] || state.sheet;
                }
                showSheets(select, state);
                if (field) field.hidden = false;
                if (state.validSheets) {
                    checkManualSheet();
                } else if (view === 'report') {
                    status(view, Object.keys(detailFiles).length ? '已选择排班表，可生成业绩表。' : '已选择排班表。请选择千川小时级明细。');
                } else {
                    void refreshPartTime();
                }
            } catch (error) {
                if (version !== state.version) return;
                if (fallback && state.manualTask === rosterTask.id) manualRoster('invalid');
                status(view, error.message, true);
            }
        });
        select.addEventListener('change', () => {
            state.sheet = select.value;
            if (view === 'report') {
                state.version = (state.version ?? 0) + 1;
                if (rosterTask?.id) requestedRoster = rosterTask.id;
                invalidateReport();
                checkManualSheet();
            } else void refreshPartTime();
        });
    }

    for (const store of stores) {
        const hourly = fileCard(store, '.xlsx,.xls,.csv');
        get('detail-files').append(hourly.label);
        detailInputs.set(store, hourly.input);
        bindFile(hourly.input, (file) => {
            manualDetailFiles.set(store, file);
            applyDetails();
            status('report', '已选择 ' + store + ' 的小时明细。');
        });

    }

    setupSource('report', get('schedule-file'), get('schedule-sheet'));
    setupSource('parttime', get('parttime-file'), get('parttime-sheet'), get('parttime-sheet-field'));
    renderVault();

    get('reset').addEventListener('click', () => {
        const source = sources.report;
        Object.assign(source, { version: (source.version ?? 0) + 1, workbook: null, file: null, sheet: '', validSheets: null });
        requestedRoster = rosterTask?.state === 'paused' && rosterTask.roster === 'pending' ? undefined : rosterTask?.id;
        manualRoster('');
        clearRevision++;
        ignoreCurrentSyncedVersions();
        manualDetailFiles.clear();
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
        const split = get('stores-tab').getAttribute('aria-selected') === 'true';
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

    async function refreshPartTime() {
        if (active !== 'parttime') return;
        const version = ++resolvedVersion;
        const input = sources.parttime.file ? sources.parttime : sources.report;
        if (!input.workbook) {
            renderPartTime(null);
            status('parttime', '请选择排班表文件。');
            return;
        }
        status('parttime', '正在读取文件…');
        try {
            const model = await analysis.partTime({
                shifts: calc.readSchedule(input.workbook, input.sheet), scheduleFile: input.file,
                sheetName: input.sheet, hourly: detailFiles, generated: report?.storeFiles
            });
            if (version !== resolvedVersion || active !== 'parttime') return;
            renderPartTime(model);
            status('parttime', model.warning || input.file.name + ' / ' + input.sheet, Boolean(model.warning));
        } catch (error) {
            if (version === resolvedVersion && active === 'parttime') status('parttime', error.message, true);
        }
    }

    function selectTab(tab) {
        for (const candidate of tabs) {
            const selected = tab === candidate;
            candidate.setAttribute('aria-selected', String(selected));
            candidate.tabIndex = selected ? 0 : -1;
        }
        const view = tab.getAttribute('aria-controls').slice(3);
        get(view).setAttribute('aria-labelledby', tab.id);
        if (active === view) return;
        active = view;
        const partTime = active === 'parttime';
        get('report').hidden = partTime;
        get('vault').hidden = partTime;
        document.getElementById('openPerformanceCollection').hidden = partTime;
        document.getElementById('performanceCollectionOptions').hidden = partTime;
        get('parttime').hidden = !partTime;
        resolvedVersion++;
        if (partTime) void refreshPartTime();
        else refreshVisibleDetails();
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

    window.addEventListener('qianchuan:roster', ({ detail }) => void loadSyncedRoster(detail));
    window.addEventListener('performance:show', () => {
        refreshVisibleDetails();
        requestAnimationFrame(syncCharts);
    });
    window.addEventListener('qianchuan:archive', ({ detail }) => {
        if (detail.type !== 'performance') return;
        // 油猴归档不带任务区间。独立补传后恢复选择最新区间。
        if (!detail.startDate && !(rosterTask?.roster && ['running', 'paused'].includes(rosterTask.state))) rosterPeriod = undefined;
        if (syncingDetails) refreshAfterSync = true;
        else void loadSyncedDetails();
    });
    window.addEventListener('focus', refreshVisibleDetails);
    document.addEventListener('visibilitychange', refreshVisibleDetails);
    new MutationObserver(syncCharts).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
})();
