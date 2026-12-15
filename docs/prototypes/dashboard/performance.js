(() => {
    const get = id => document.getElementById(id);
    const tabs = ['汇总全直播间', '汇总分直播间', '兼职计费'];
    const clean = value => String(value ?? '').replace(/\u00b7/g, ' ');
    const text = value => ui.esc(clean(value));
    const hours = n => +n.toFixed(2) + ' 小时';
    const amount = n => n == null ? '—' : ui.money(n);
    const sum = (rows, key) => rows.reduce((n, row) => n + (row[key] || 0), 0);
    let tab = 0, storeIndex = 0, demo, local, loading;

    const style = document.createElement('style');
    style.textContent = `
        #perfMain .between { flex-wrap:wrap }
        .perf-metrics { display:grid; grid-template-columns:repeat(4,1fr); gap:18px; padding:14px 0 4px }
        .perf-metrics>div { padding-left:22px; border-left:1px solid var(--line) }
        .perf-metrics>div:first-child { padding:0; border:0 }
        .perf-metrics strong { display:block; margin-top:7px; font-size:clamp(20px,2vw,30px); font-weight:600; font-variant-numeric:tabular-nums }
        .perf-name { display:flex; align-items:center; gap:10px; color:var(--ink); font-weight:600 }
        .perf-name i { display:grid; place-items:center; width:30px; height:30px; border-radius:50%; background:color-mix(in srgb,currentColor 10%,transparent); font-style:normal }
        .perf-person { cursor:pointer }
        .perf-person:hover { background:var(--wash) }
        .perf-files .row>div { min-width:0; flex:1; overflow-wrap:anywhere }
        .perf-files .row { padding:10px 0; border-bottom:1px solid var(--line) }
        .perf-files select { max-width:100%; margin-top:8px }
        @media(max-width:780px) {
            .perf-metrics { grid-template-columns:repeat(2,minmax(0,1fr)); overflow-wrap:anywhere }
            .perf-metrics>div { padding:0; border:0 }
            #perfMain .seg { max-width:100%; overflow:auto }
        }
    `;
    document.head.append(style);

    function sample(start, end) {
        const shifts = [], files = {};
        const people = [['小陈', '安琪', '小乔', '言言', '夏禾', '思雨'], ['小林', '南风', '小宇', '阿宁', '小满', '子涵']];
        ui.stores.forEach((store, index) => {
            const hourly = new Map();
            files[store] = { hourly, name: `${start} 至 ${end}` };
            for (let ms = Date.parse(start); ms <= Date.parse(end); ms += 86400000) {
                const date = new Date(ms).toISOString().slice(0, 10);
                const d = +date.slice(-2);
                for (const slot of [0, 1]) {
                    const first = 9 + slot * 4;
                    let gmv = 0, cost = 0;
                    for (let hour = first; hour < first + 4; hour++) {
                        const sales = 1100 + (d * 913 + index * 571 + hour * 327) % 3600;
                        const spend = Math.round(sales / (3 + (hour + d + index) % 4));
                        hourly.set(`${date}|${hour}`, { gmv: sales, cost: spend });
                        gmv += sales;
                        cost += spend;
                    }
                    ['主播', '中控'].forEach((role, i) => {
                        const person = people[i][(index * 2 + slot + d + i) % 6];
                        shifts.push({ store, date, person, role, time: `${first}:00-${first + 4}:00`,
                            hours: 4, gmv, cost, part: (index + slot + d + i) % 4 === 2 });
                    });
                }
            }
        });
        return { start, end, shifts, files };
    }

    function loadTools() {
        const script = path => new Promise((resolve, reject) => {
            const tag = document.createElement('script');
            tag.src = '../../../backend/' + path;
            tag.onload = resolve;
            tag.onerror = () => reject(new Error('读取本地表格需要项目目录中的 backend 依赖'));
            document.head.append(tag);
        });
        return loading ??= Promise.all(['node_modules/xlsx-js-style/dist/xlsx.bundle.js', 'node_modules/exceljs/dist/exceljs.min.js',
            'src/presentation/renderer/performance/calculation.js', 'src/presentation/renderer/performance/analysis.js'].map(script))
            .catch(error => { loading = null; throw error; });
    }

    async function importFile(file, store, sheet) {
        const panel = get('perfFiles');
        panel.querySelectorAll('button,select,input').forEach(el => { el.disabled = true; });
        let notice = '';
        try {
            await loadTools();
            const next = local || { shifts: [], files: {} };
            if (store) {
                const hourly = await performanceCalc.readHourly(file);
                if (!hourly.size) throw new Error('未找到有效的小时明细');
                next.files[store] = { hourly, name: file.name };
            } else {
                const book = await performanceCalc.readWorkbook(file);
                const names = sheet ? [sheet] : book.SheetNames;
                const sheetName = names.find(name => performanceCalc.readSchedule(book, name).length);
                if (!sheetName) throw new Error('未识别到排班班次');
                const shifts = performanceCalc.readSchedule(book, sheetName);
                const part = await performanceAnalysis.partTime({ shifts, sheetName, scheduleFile: file });
                const marked = new Map(part.rows.map(row => [row.cell, row.person]));
                notice = clean(part.warning);
                Object.assign(next, { file, sheetName, sheets: book.SheetNames, shifts: shifts.map(s => ({
                    ...s, part: marked.has(s.cell), person: marked.get(s.cell) || s.person, hours: (s.endMinute - s.startMinute) / 60
                })) });
            }
            local = next;
            refresh();
        } catch (error) {
            notice = clean(error.message);
        } finally {
            if (panel.isConnected && get('dialog').open) openFiles(notice);
            else if (notice) ui.toast(notice);
        }
    }

    function openFiles(notice = '') {
        const { icon, modal } = ui;
        const data = local || demo;
        const files = [local ? local.file : { name: '示例排班表' }, ...ui.stores.map(store => data.files[store])];
        modal('排班与小时明细', `<div class="stack perf-files" id="perfFiles">
            ${files.map((f, i) => `<div class="row">${icon(i ? 'store' : 'calendar', 20)}<div>
                <h3>${i ? ui.stores[i - 1] : '排班表'}</h3>
                <span class="muted small">${text(f?.name || '未选择')}</span>
                ${!i && local?.sheets ? `<select id="perfSheet" aria-label="工作表">${local.sheets.map((s, n) =>
                    `<option value="${n}" ${local.sheetName === s ? 'selected' : ''}>${text(s)}</option>`).join('')}</select>` : ''}
                </div>${i && f ? `<button class="btn small" data-detail="${i}" title="导出小时明细" aria-label="导出${ui.stores[i - 1]}小时明细">${icon('download', 15)}</button>` : ''}
                <button class="btn small" data-file="${i}">${icon('upload', 15)}${f ? '替换' : '选择'}</button>
                <input type="file" hidden accept="${i ? '.csv,.xls,.xlsx' : '.xls,.xlsx'}"></div>`).join('')}
            ${notice ? `<div class="amber small" role="alert">${text(notice)}</div>` :
                `<div class="muted small">${local ? '仅使用已选择的本地文件' : '选择本地文件后，示例数据将退出计算'}</div>`}
        </div>`, `${local ? '<button class="btn" id="perfReset">恢复示例</button>' : ''}<button class="btn primary" id="perfDone">完成</button>`);
        get('perfFiles').querySelectorAll('[data-file]').forEach(btn => {
            const input = btn.nextElementSibling;
            btn.onclick = () => input.click();
            input.onchange = () => { if (input.files[0]) importFile(input.files[0], ui.stores[+btn.dataset.file - 1]); };
        });
        get('perfFiles').querySelectorAll('[data-detail]').forEach(btn => btn.onclick = () => {
            const i = +btn.dataset.detail;
            const rows = [...files[i].hourly].map(([key, value]) => {
                const [date, hour] = key.split('|');
                return [date, hour.padStart(2, '0') + ':00:00', value.cost, value.gmv];
            });
            ui.csv(ui.stores[i - 1] + '_小时明细.csv', [['日期', '时段', '消耗', 'GMV'], ...rows]);
        });
        if (get('perfSheet')) get('perfSheet').onchange = event => importFile(local.file, null, local.sheets[event.target.value]);
        if (get('perfReset')) get('perfReset').onclick = () => { local = null; ui.closeModal(); refresh(); };
        get('perfDone').onclick = ui.closeModal;
    }

    function currentRows() {
        const data = local || demo;
        return data.shifts.filter(s => s.person && (tab !== 1 || s.store === ui.stores[storeIndex]) && (tab !== 2 || s.part)).map(s => {
            const hourly = data.files[s.store]?.hourly;
            if (!local || !hourly) return s;
            const value = performanceCalc.shiftValue(hourly, s);
            return value.minutesMatched ? { ...s, ...value } : s;
        });
    }

    function refresh() {
        if (!get('perfMain')) return;
        const { icon, stores } = ui;
        const rows = currentRows();
        const grouped = new Map();
        for (const row of rows) {
            const key = row.role + row.person;
            if (!grouped.has(key)) grouped.set(key, []);
            grouped.get(key).push(row);
        }
        const people = [...grouped.values()].sort((a,b) => sum(b,'gmv') - sum(a,'gmv'));
        const anchors = rows.filter(r => r.role === '主播');
        const matched = anchors.some(s => s.gmv != null);
        const metrics = [['涉及人员', new Set(rows.map(s => s.person)).size + ' 人'], [tab === 2 ? '兼职工时' : '总工时', hours(sum(rows, 'hours'))],
            ['主播成交额', matched ? amount(sum(anchors,'gmv')) : '—'], ['主播投放消耗', matched ? amount(sum(anchors,'cost')) : '—']];
        const scope = local ? '本地表格' : `${demo.start} 至 ${demo.end}`;
        const missing = local && rows.filter(s => (s.minutesMatched || 0) < s.endMinute - s.startMinute).length;
        get('perfMain').innerHTML = `<section class="glass pad stack">
            <div class="row between"><div class="seg">${tabs.map((label,i) =>
                `<button data-tab="${i}" class="${i === tab ? 'active' : ''}" aria-pressed="${i === tab}">${label}</button>`).join('')}</div>
                <button class="btn" id="perfOpen">${icon('file')}排班与小时明细${icon('right', 14)}</button></div>
            <div class="perf-metrics">${metrics.map(([k,v],i) => `<div><span class="small muted">${k}</span>
                <strong class="${i === 2 ? 'blue' : ''}">${v}</strong></div>`).join('')}</div>
        </section><section class="glass pad stack"><div class="row between">
            <div class="actions"><h2>${tab === 2 ? '兼职班次' : '人员业绩'}</h2>
            ${tab === 1 ? `<select id="perfStore" aria-label="直播间">${stores.map((s,i) =>
                `<option value="${i}" ${i === storeIndex ? 'selected' : ''}>${s}</option>`).join('')}</select>` : ''}
            <span class="small muted">${scope}</span>${missing ? `<span class="badge amber">${missing} 个班次明细不全</span>` : ''}</div>
            <button class="btn" id="perfExport" ${rows.length ? '' : 'disabled'}>${icon('download')}生成结果表</button></div>
            <div class="table-scroll"><table><thead><tr><th>人员</th><th>角色</th>
            ${['班次','工时','成交额','投放消耗','ROI',''].map(k=>`<th class="num">${k}</th>`).join('')}</tr></thead>
            <tbody>${people.map((group,i) => {
                const {person, role} = group[0];
                const gmv = group.some(r => r.gmv != null) ? sum(group,'gmv') : null;
                const cost = gmv == null ? null : sum(group,'cost');
                return `<tr class="perf-person" data-person="${i}"><td><div class="perf-name">
                    <i class="${['blue','green','amber'][i % 3]}">${text([...person].at(-1))}</i>${text(person)}</div></td>
                    <td>${role}</td><td class="num">${group.length}</td><td class="num">${hours(sum(group,'hours'))}</td>
                    <td class="num">${amount(gmv)}</td><td class="num">${amount(cost)}</td><td class="num">${cost ? (gmv/cost).toFixed(2) : '—'}</td>
                    <td class="num"><button class="btn small" aria-label="查看班次">${icon('right',14)}</button></td></tr>`;
            }).join('') || `<tr><td colspan="8">${local && !local.file ? '请选择排班表' : '没有匹配的班次'}</td></tr>`}</tbody></table></div></section>`;
        get('perfOpen').onclick = () => openFiles();
        get('syncPerf').onclick = () => window.openSync('performance', (tab === 1 ? stores[storeIndex] : '全部店铺') + ' ' + scope);
        get('perfMain').querySelectorAll('[data-tab]').forEach(btn => btn.onclick = () => { tab = +btn.dataset.tab; refresh(); });
        if (get('perfStore')) get('perfStore').onchange = e => { storeIndex = +e.target.value; refresh(); };
        get('perfMain').querySelectorAll('[data-person]').forEach(el => el.onclick = () => {
            const group = people[el.dataset.person];
            ui.modal(clean(group[0].person) + ' 班次', `<div class="table-scroll"><table><thead><tr>
                <th>日期</th><th>店铺</th><th>时段</th><th class="num">成交额</th></tr></thead><tbody>${group.map(s =>
                `<tr><td>${s.date}</td><td>${text(s.store)}</td><td>${s.time}</td><td class="num">${amount(s.gmv)}</td></tr>`).join('')}</tbody></table></div>`, '');
        });
        get('perfExport').onclick = () => ui.csv(tabs[tab] + (tab === 1 ? stores[storeIndex] : '') + '.csv',
            [['日期','店铺','角色','人员','班次','工时','成交额','消耗'], ...rows.map(s =>
                [s.date,s.store,s.role,s.person,s.time,+s.hours.toFixed(2),s.gmv ?? '',s.cost ?? ''])]);
    }

    window.performancePage = () => {
        demo ??= sample(ui.today.slice(0,7) + '-01', ui.today);
        get('page').innerHTML = `<div class="page-head"><h1>业绩汇总</h1><div class="actions">
            <button class="btn" id="syncPerf">${ui.icon('sync')}同步到飞书</button>${collection.buttons('performance')}
            </div></div><div id="collectOptions"></div><div id="perfMain" class="stack"></div>`;
        collection.bind('performance', '三店小时明细', ({start,end}) => {
            demo = sample(start, end);
            if (local) ui.toast('已更新示例明细，保留本地表格');
            refresh();
        });
        refresh();
    };
})();
