(() => {
    const get = id => document.getElementById(id);
    const titles = { products: '乘方商品', performance: '直播业绩', industry: '行业榜单' };
    const shops = ['鞋类旗舰店', '女鞋旗舰店', '官方旗舰店'];
    const day = 86400000;
    const iso = date => new Date(date).toISOString().slice(0, 10);
    const label = kind => kind === 'industry' ? '开始采集' : '自动采集';
    let task, timer;

    const style = document.createElement('style');
    style.textContent = `
        .collect-buttons { display:inline-flex; flex:none; align-items:stretch }
        .collect-buttons .btn:first-child:not(:last-child) { border-radius:99px 0 0 99px; padding-right:13px }
        .collect-buttons .btn + .btn { border-radius:0 99px 99px 0; padding-inline:9px 12px; border-left:1px solid #ffffff60 }
        .collect-buttons [aria-expanded=true] svg { transform:rotate(180deg) }
        .collect-buttons svg { transition:transform .32s cubic-bezier(.2,.9,.3,1.2) }
        #collectOptions:empty, #progress:empty { display:none }
        .collect-form, .collect-progress { display:flex; align-items:center; flex-wrap:wrap; gap:14px; padding:16px 20px }
        .collect-form { align-items:end }
        .collect-form label { display:grid; gap:6px; min-width:130px; flex:1; color:var(--muted); font-size:12px }
        .collect-form input, .collect-form select { width:100%; min-width:0; color:var(--ink); font-size:14px }
        .collect-form label:last-child { min-width:78px; flex:.45 }
        .collect-progress { font-size:14px }
        .collect-progress .muted { flex:1 1 180px; overflow-wrap:anywhere }
        .collect-progress progress { flex:1 1 130px; height:7px; accent-color:var(--blue) }
        .collect-progress progress::-webkit-progress-bar { background:var(--wash); border-radius:9px }
        .collect-progress progress::-webkit-progress-value { background:var(--blue); border-radius:9px }
        .collect-progress progress { appearance:none }
        .collect-progress output { width:4ch; text-align:right; font-variant-numeric:tabular-nums }
        @media(prefers-reduced-motion:reduce) { .collect-buttons svg { transition:none } }
    `;
    document.head.append(style);

    function buttons(kind) {
        return `<div class="collect-buttons" data-collect="${kind}">
            <button type="button" class="btn primary" id="collectStart">${ui.icon('play', 16)}<span>${label(kind)}</span></button>
            ${kind === 'industry' ? '' : `<button type="button" class="btn primary" id="collectToggle"
                aria-expanded="false" aria-controls="collectOptions" aria-label="采集选项" title="采集选项">${ui.icon('down', 16)}</button>`}
        </div>`;
    }

    function defaults(kind, date = ui.today) {
        if (kind === 'products') return { start: iso(Date.parse(date) - 2 * day), end: date, archive: date };
        if (kind === 'industry') return { start: date, end: date, archive: date };
        const start = date.slice(0, 7) + '-01';
        const next = new Date(start);
        next.setUTCMonth(next.getUTCMonth() + 1);
        return { start, end: iso(next) < ui.today ? iso(next) : ui.today, archive: ui.today };
    }

    function showOptions(kind) {
        const product = kind === 'products';
        const { today } = ui;
        get('collectOptions').innerHTML = `<form id="collectForm" class="glass collect-form">
            ${product ? `<label>归档日期<input name="archive" type="date" value="${today}" max="${today}" required></label>`
                : `<label>月份<input name="month" type="month" value="${today.slice(0, 7)}" max="${today.slice(0, 7)}"></label>`}
            <label>开始日期<input name="start" type="date" required></label>
            <label>结束日期<input name="end" type="date" required></label>
            <button class="btn" type="button">${product ? '近 3 天' : '本月'}</button>
            ${product ? `<label>人群范围<select name="audience"><option>仅八大人群</option><option>完整人群</option></select></label>
            <label>并发数<input name="concurrency" type="number" min="1" max="10" value="10" required></label>` : ''}
        </form>`;
        const form = get('collectForm');
        const { archive, month, start, end } = form.elements;
        function updateRange() {
            const date = product ? archive.value : month.value && month.value + '-01';
            if (!date || date > today) return;
            const range = defaults(kind, date);
            start.max = end.max = range.archive;
            start.value = range.start;
            end.value = range.end;
        }
        (archive || month).onchange = updateRange;
        if (month) start.onchange = end.onchange = () => { month.value = ''; };
        form.querySelector('button').onclick = () => {
            if (month) month.value = today.slice(0, 7);
            if (archive && !archive.value) archive.value = today;
            updateRange();
        };
        form.onsubmit = event => { event.preventDefault(); get('collectStart').click(); };
        updateRange();
    }

    function syncControls() {
        const button = get('collectStart');
        if (!button) return;
        const kind = button.parentElement.dataset.collect;
        button.disabled = !!task;
        button.querySelector('span').textContent = task?.kind === kind ? (task.paused ? '已暂停' : '采集中') : label(kind);
        if (get('collectToggle')) get('collectToggle').disabled = !!task;
        get('collectForm')?.querySelectorAll('input,select,button').forEach(el => { el.disabled = !!task; });
    }

    function finish(completed) {
        clearInterval(timer);
        const { kind, options, onDone } = task;
        task = null;
        syncControls();
        get('progress').innerHTML = `<div class="glass collect-progress" role="status">
            <strong class="${completed ? 'green' : 'muted'}">${titles[kind]} ${completed ? '采集完成' : '已停止'}</strong>
            <span class="muted">${ui.esc(options.scopeText)}</span>
            <button type="button" class="btn small" aria-label="关闭采集状态">${ui.icon('close', 16)}</button>
        </div>`;
        get('progress').querySelector('button').onclick = () => get('progress').replaceChildren();
        if (completed) onDone?.(options);
    }

    function start(kind, options, onDone) {
        task = { kind, options, onDone, paused: false };
        syncControls();
        const area = get('progress');
        area.innerHTML = `<div class="glass collect-progress">
            <strong>${titles[kind]}</strong><span class="muted"></span>
            <progress max="60" value="0" aria-label="采集进度"></progress><output>0%</output>
            <button type="button" class="btn small" id="collectPause"></button>
            <button type="button" class="btn small" id="collectStop">${ui.icon('stop', 14)}停止</button>
        </div>`;
        const bar = area.querySelector('progress');
        const pause = get('collectPause');
        function describe() {
            const step = Math.floor(bar.value / 20);
            const detail = kind === 'industry' ? options.scopeText : `${step + 1}/3  ${shops[step]}  ${options.start} 至 ${options.end}`;
            area.querySelector('.muted').textContent = (task.paused ? '已暂停  ' : '') + detail;
            pause.innerHTML = task.paused ? ui.icon('play', 14) + '继续' : ui.icon('pause', 14) + '暂停';
        }
        describe();
        pause.onclick = () => { task.paused = !task.paused; syncControls(); describe(); };
        get('collectStop').onclick = () => finish(false);
        timer = setInterval(() => {
            if (task.paused) return;
            if (++bar.value >= bar.max) return finish(true);
            area.querySelector('output').textContent = Math.round(bar.value / bar.max * 100) + '%';
            if (bar.value % 20 === 0) describe();
        }, 300);
    }

    function bind(kind, scopeText, onDone) {
        const button = get('collectStart');
        if (!button) return;
        const toggle = get('collectToggle');
        if (toggle) toggle.onclick = () => {
            const open = toggle.getAttribute('aria-expanded') !== 'true';
            toggle.setAttribute('aria-expanded', String(open));
            if (open) showOptions(kind);
            else get('collectOptions').replaceChildren();
        };
        button.onclick = () => {
            if (task) return;
            const form = get('collectForm');
            if (form && !form.reportValidity()) return;
            const options = { ...defaults(kind), ...(form && Object.fromEntries(new FormData(form))) };
            if (options.start > options.end) return ui.toast('开始日期不能晚于结束日期');
            if (kind === 'performance' && Date.parse(options.end) - Date.parse(options.start) >= 32 * day) {
                return ui.toast('采集区间最多 32 天');
            }
            const dates = `${options.start} 至 ${options.end}`;
            options.scopeText = kind === 'industry' ? ui.clean(scopeText)
                : kind === 'products' ? `三店商品  ${dates}  归档于 ${options.archive}` : `三店小时明细  ${dates}`;
            start(kind, options, onDone);
        };
        syncControls();
    }

    window.collection = { buttons, bind };
})();
