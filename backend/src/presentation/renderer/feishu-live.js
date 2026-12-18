(() => {
    const get = id => document.getElementById(id);
    if (get('feishuTab').dataset.enabled !== 'true') return;
    const panel = get('archivePanel');
    const floating = get('archiveFloat');
    const start = get('archiveStart');
    const stop = get('archiveStop');
    const resume = get('archiveResume');
    const all = get('archiveAll');
    const from = get('archiveFrom'), to = get('archiveTo');
    const buttons = [...panel.querySelectorAll('[data-archive-range]')];
    const cards = new Map();
    const clean = text => String(text ?? '').replaceAll('\u00b7', ' ');
    const active = state => ['running', 'stopping'].includes(state);
    const day = time => new Date(time).toISOString().slice(0, 10);
    const count = n => Number(n || 0).toLocaleString('zh-CN');
    const confirmVerification = window.bindVerification('直播大屏', '罗盘', () => request('stop'));
    let latest, timer, posting = false, sequence = 0;
    let live = location.hash === '#feishu-live';

    function node(tag, text, className) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        el.textContent = clean(text);
        return el;
    }

    function show(value, updateHash) {
        live = value;
        get('feishuLiveMode').setAttribute('aria-pressed', String(live));
        get('feishuRosterMode').setAttribute('aria-pressed', String(!live));
        get('feishuRosterSection').hidden = live;
        panel.hidden = !live;
        if (updateHash) history.replaceState(null, '', live ? '#feishu-live' : '#feishu');
        if (live) void request();
    }

    function ranges() {
        const now = Date.now() + 28800000;
        const today = day(now), first = today.slice(0, 8) + '01', yesterday = day(now - 86400000);
        const last = day(Date.parse(first) - 86400000);
        return { yesterday: [yesterday, yesterday], month: [first, today], last: [last.slice(0, 8) + '01', last] };
    }

    function selected() {
        return [...cards.values()].filter(card => card.check.checked).map(card => card.check.value);
    }

    function controls() {
        const running = active(latest?.state);
        const lock = running || posting;
        const chosen = selected();
        const values = ranges();
        from.max = to.max = values.month[1];
        from.disabled = to.disabled = all.disabled = lock;
        all.checked = cards.size > 0 && chosen.length === cards.size;
        all.indeterminate = chosen.length > 0 && !all.checked;
        for (const card of cards.values()) card.check.disabled = lock;
        for (const button of buttons) {
            const [a, b] = values[button.dataset.archiveRange];
            button.disabled = lock;
            button.setAttribute('aria-pressed', String(a === from.value && b === to.value));
        }
        start.hidden = running;
        start.disabled = lock || !chosen.length || !from.value || !to.value || from.value > to.value || to.value > to.max;
        stop.hidden = !running || latest.remote;
        stop.disabled = posting || latest?.state === 'stopping';
        resume.hidden = !['stopped', 'failed'].includes(latest?.state);
        resume.disabled = posting;
        resume.title = latest?.job ? latest.job.from + ' 至 ' + latest.job.to + '  ' + latest.job.shops.join('、') : '';
    }

    function createShop(shop) {
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.value = shop;
        check.checked = shop === 'chikoku官方旗舰店';
        check.addEventListener('change', controls);
        const label = node('label');
        label.append(check, node('span', shop));
        const row = node('div', '', 'la-shop');
        const status = node('span');
        const sessions = node('span', '—', 'la-number');
        const products = node('span', '—', 'la-number');
        sessions.dataset.label = '场次';
        products.dataset.label = '商品';
        const links = node('div', '', 'fs-links');
        const step = node('li');
        const info = node('div');
        const detail = node('span');
        const bar = node('div', '', 'la-bar');
        const fill = node('i');
        bar.append(fill);
        info.append(node('strong', shop.replace(/^chikoku/, '')), detail);
        step.append(info, bar);
        row.append(label, status, sessions, products, links);
        get('archiveShops').append(row);
        get('archiveSteps').append(step);
        return { check, row, status, sessions, products, links, step, detail, bar, fill };
    }

    function renderLinks(container, urls) {
        if (container.dataset.url === (urls?.dataUrl || '')) return;
        container.dataset.url = urls?.dataUrl || '';
        container.replaceChildren();
        if (!urls) {
            container.append(node('span', '未同步'));
            return;
        }
        for (const [title, url] of [['数据', urls.dataUrl], ['商品', urls.productUrl]]) {
            const link = node('a', title);
            link.href = url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.title = '直播大屏-' + title;
            container.append(link);
        }
    }

    function meter(card, item) {
        card.step.hidden = !item;
        if (!item) return;
        const numbers = [...item.message.matchAll(/(?:^|\s)(\d+)\/(\d+)(?=\s|$)/g)].at(-1);
        const fraction = item.state === 'completed' ? 1 : numbers && +numbers[2] ? Number(numbers[1]) / Number(numbers[2]) : null;
        card.bar.hidden = fraction === null || item.waitingForVerification;
        card.fill.style.transform = 'scaleX(' + Math.min(fraction ?? 0, 1) + ')';
        card.step.dataset.state = item.waitingForVerification ? 'waiting' : item.state;
        card.detail.textContent = clean(item.message);
    }

    function render(data) {
        const running = active(data.state);
        const restore = data.job && (running || (!latest && data.state !== 'completed'));
        latest = data;
        panel.dataset.state = data.state;
        if (restore) {
            from.value = data.job.from;
            to.value = data.job.to;
        }
        const shops = [...data.shops].sort((a, b) => Number(b === 'chikoku官方旗舰店') - Number(a === 'chikoku官方旗舰店'));
        for (const shop of shops) {
            if (!cards.has(shop)) cards.set(shop, createShop(shop));
            const card = cards.get(shop);
            if (restore) card.check.checked = data.job.shops.includes(shop);
            const item = data.items.find(i => i.shop === shop);
            card.row.dataset.state = item?.waitingForVerification ? 'waiting' : item?.state || 'idle';
            card.status.textContent = clean(item?.message || '—');
            card.sessions.textContent = item ? count(item.sessions) : '—';
            card.products.textContent = item ? count(item.products) : '—';
            renderLinks(card.links, data.destinations[shop]);
            meter(card, item);
        }
        const done = data.items.filter(i => i.state === 'completed').length;
        const sum = key => count(data.items.reduce((n, i) => n + (i[key] || 0), 0));
        const scope = data.job && (data.job.from === data.job.to ? data.job.from : data.job.from + ' 至 ' + data.job.to);
        const result = data.job ? [scope, clean(data.message), sum('sessions') + ' 场', sum('products') + ' 条商品'] : [];
        get('archiveStatus').textContent = result.join('   ');
        get('archiveCount').textContent = done + '/' + data.items.length + ' 店  ' + sum('sessions') + ' 场';
        floating.hidden = !running;
        confirmVerification(data, posting || data.remote);
        controls();
    }

    async function request(action) {
        if (posting || (!action && document.hidden)) return;
        clearTimeout(timer);
        const current = ++sequence;
        posting = Boolean(action);
        if (posting) controls();
        try {
            const options = { cache: 'no-store', signal: AbortSignal.timeout(12000) };
            if (action) {
                options.method = 'POST';
                options.headers = { 'Content-Type': 'application/json' };
                options.body = JSON.stringify(action === 'start' ?
                    { shops: selected(), from: from.value, to: to.value } : { id: latest.id });
            }
            const response = await fetch('/api/feishu/live' + (action ? '/' + action : ''), options);
            const result = await response.json();
            if (current !== sequence) return;
            posting = false;
            if (response.ok) render(result);
            else {
                controls();
                get('archiveStatus').textContent = clean(result.error || '同步失败，请重试。');
            }
        } catch {
            if (current !== sequence) return;
            posting = false;
            controls();
            get('archiveStatus').textContent = '无法连接本机总控，正在重试';
            if (!floating.hidden) get('archiveCount').textContent = '正在重连';
        } finally {
            if (current === sequence && !document.hidden) {
                timer = setTimeout(request, active(latest?.state) ? 600 : !panel.hidden && !get('feishuPanel').hidden ? 6000 : 12000);
            }
        }
    }

    function move(x, y) {
        const rect = floating.getBoundingClientRect();
        floating.style.left = Math.max(8, Math.min(x, document.documentElement.clientWidth - rect.width - 8)) + 'px';
        floating.style.top = Math.max(8, Math.min(y, innerHeight - rect.height - 8)) + 'px';
        floating.style.bottom = floating.style.right = 'auto';
    }
    const handle = floating.querySelector('.la-float-head');
    let drag;
    handle.addEventListener('pointerdown', event => {
        if (event.target.closest('button') || event.button !== 0) return;
        const { left, top } = floating.getBoundingClientRect();
        drag = { x: event.clientX - left, y: event.clientY - top };
        handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', event => {
        if (drag) move(event.clientX - drag.x, event.clientY - drag.y);
    });
    handle.addEventListener('lostpointercapture', () => { drag = null; });
    new ResizeObserver(() => {
        if (floating.hidden || !floating.style.left) return;
        const { left, top } = floating.getBoundingClientRect();
        move(left, top);
    }).observe(floating);
    window.addEventListener('resize', () => {
        if (floating.style.left) floating.style.cssText = '';
    });
    get('archiveToggle').addEventListener('click', event => {
        const steps = get('archiveSteps');
        steps.hidden = !steps.hidden;
        event.currentTarget.setAttribute('aria-expanded', String(!steps.hidden));
        event.currentTarget.setAttribute('aria-label', (steps.hidden ? '展开' : '收起') + '同步进度');
    });
    get('archiveJump').addEventListener('click', () => {
        get('feishuTab').click();
        show(true, true);
        panel.scrollIntoView({ block: 'nearest' });
    });

    for (const button of buttons) button.addEventListener('click', () => {
        [from.value, to.value] = ranges()[button.dataset.archiveRange];
        controls();
    });
    for (const input of [from, to]) input.addEventListener('input', controls);
    all.addEventListener('change', () => {
        for (const card of cards.values()) card.check.checked = all.checked;
        controls();
    });
    start.addEventListener('click', () => request('start'));
    stop.addEventListener('click', () => request('stop'));
    resume.addEventListener('click', () => request('resume'));
    get('feishuRosterMode').addEventListener('click', () => show(false, true));
    get('feishuLiveMode').addEventListener('click', () => show(true, true));
    window.addEventListener('feishu:show', () => show(live, false));
    document.addEventListener('visibilitychange', () => request());
    [from.value, to.value] = ranges().yesterday;
    void request();
})();
