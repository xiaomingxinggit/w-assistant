(() => {
    const api = window.electronAPI?.browser;
    if (!api) return;
    const get = id => document.getElementById(id);
    const tab = get('browserTab');
    const panel = get('browserPanel');
    const address = get('browserAddress');
    const tabs = get('browserTabs');
    const cards = get('shopCards');
    const surface = get('browserSurface');
    const note = get('browserMessage');
    const follow = get('followTask');
    const autoReveal = get('autoReveal');
    const split = get('splitBrowser');
    const divider = get('browserDivider');
    const wide = matchMedia('(min-width: 1200px)');
    const zoom = get('browserZoom');
    const labels = { shop: '抖店', compass: '罗盘', qianchuan: '千川' };
    const clean = text => String(text || '').replaceAll('\u00b7', ' ').trim();
    const shortName = text => clean(text).replace(/^chikoku/i, '');
    let state, active, revision = 0, previousBounds, frame, lastTab;
    let docked = false, resizing = false, newTab = false;
    let fraction = Number(localStorage.getItem('browserSplit')) || 0.42;
    tab.hidden = false;
    split.hidden = !wide.matches;

    get('initializeLive').title = '在内置浏览器打开三家店';
    get('markChrome').innerHTML = '<circle cx="20" cy="20" r="19" fill="var(--accent-blue)"/>' +
        '<g fill="none" stroke="white" stroke-width="1.8"><circle cx="20" cy="20" r="12"/>' +
        '<ellipse cx="20" cy="20" rx="5.5" ry="12"/><path d="M8 20h24"/></g>';
    for (const node of document.querySelectorAll('.live-browser strong, #liveForm label, #liveForm [aria-label]')) {
        for (const child of node.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) child.data = child.data.replace('Chrome ', '店铺 ');
        }
        if (node.hasAttribute('aria-label')) node.setAttribute('aria-label', node.getAttribute('aria-label').replace('Chrome ', '店铺 '));
    }

    function message(text) {
        note.hidden = !text;
        note.textContent = clean(text);
    }

    function failed(error) {
        message(error?.message?.split('Error: ').at(-1) || '浏览器操作失败，请重试。');
    }

    function place() {
        const visible = active && !resizing && !panel.hidden && !surface.hidden && !document.hidden &&
            !document.querySelector('dialog[open], [aria-modal="true"]:not([hidden]):not(dialog)');
        const rect = visible && surface.getBoundingClientRect();
        const bounds = rect && rect.width && rect.height && rect.y >= 48 ?
            { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
        const key = JSON.stringify(bounds);
        if (key === previousBounds) return;
        previousBounds = key;
        void api.place(bounds).catch(failed);
    }

    function schedulePlace() {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(place);
    }

    function resizePanel(width) {
        const available = document.documentElement.clientWidth;
        const size = Math.round(Math.max(440, Math.min(width ?? available * fraction, available - 680)));
        if (width !== undefined) fraction = size / available;
        document.body.style.setProperty('--browser-width', size + 'px');
        divider.setAttribute('aria-valuenow', Math.round(100 * size / available));
        schedulePlace();
    }

    function showSplit(enabled) {
        docked = enabled && wide.matches;
        document.body.classList.toggle('browser-split', docked);
        panel.hidden = !docked && tab.getAttribute('aria-selected') !== 'true';
        panel.setAttribute('role', docked ? 'region' : 'tabpanel');
        split.textContent = docked ? '收起网页' : '分屏浏览';
        split.setAttribute('aria-pressed', String(docked));
        if (docked) resizePanel();
        else schedulePlace();
    }

    split.onclick = () => showSplit(!docked);
    window.addEventListener('dashboard:tab', ({ detail }) => {
        if (docked) showSplit(detail !== tab.id);
        split.hidden = !wide.matches || detail === tab.id;
    });
    window.addEventListener('resize', () => {
        split.hidden = !wide.matches || tab.getAttribute('aria-selected') === 'true';
        if (docked) showSplit(wide.matches);
        else schedulePlace();
    });
    divider.onpointerdown = event => {
        if (event.button || resizing) return;
        divider.setPointerCapture(event.pointerId);
        resizing = true;
        place();
    };
    divider.onpointermove = event => {
        if (resizing) resizePanel(document.documentElement.clientWidth - event.clientX);
    };
    divider.onlostpointercapture = () => {
        resizing = false;
        localStorage.setItem('browserSplit', fraction);
        schedulePlace();
    };
    divider.ondblclick = () => {
        fraction = 0.42;
        localStorage.removeItem('browserSplit');
        resizePanel();
    };
    divider.onkeydown = event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        resizePanel(document.documentElement.clientWidth * fraction + (event.key === 'ArrowLeft' ? 24 : -24));
        localStorage.setItem('browserSplit', fraction);
    };

    function button(label, action, title) {
        const node = document.createElement('button');
        node.type = 'button';
        node.textContent = label;
        if (title) node.title = title;
        node.onclick = action;
        return node;
    }

    function renderCards(shops) {
        if (cards.children.length) return;
        for (const profile of shops) {
            const card = document.createElement('article');
            const heading = document.createElement('h3');
            heading.textContent = clean(profile);
            const actions = document.createElement('div');
            for (const [site, label] of Object.entries(labels)) {
                const control = button(label, () => command({ type: 'open', profile, site }));
                control.dataset.site = site;
                control.setAttribute('aria-label', '打开' + shortName(profile) + label);
                actions.append(control);
            }
            card.append(heading, actions);
            cards.append(card);
        }
    }

    function renderTabs(pages) {
        tabs.hidden = !pages.length;
        const remaining = new Map([...tabs.children].map(node => [Number(node.dataset.id), node]));
        for (const page of pages) {
            const { id, profile, source, host, title, waiting, general } = page;
            let node = remaining.get(id);
            if (!node) {
                node = document.createElement('div');
                node.dataset.id = id;
                node.append(button('', () => command({ type: 'select', id })));
                tabs.append(node);
            }
            if (source === 'manual' && node.childElementCount === 1) {
                node.append(button('×', () => command({ type: 'close', id }), '关闭页面'));
            }
            remaining.delete(id);
            const site = host.startsWith('compass.') ? '罗盘' : host.startsWith('qianchuan.') ? '千川' : '抖店';
            const label = general ? clean(title || host || '新网页') : shortName(profile) + ' ' + site;
            const name = label + (waiting ? ' 待验证' : source === 'task' ? ' 采集中' : '');
            const selected = id === state.active;
            node.dataset.active = String(selected);
            node.dataset.waiting = String(waiting);
            node.firstChild.textContent = name;
            node.firstChild.title = clean(title || host);
            node.firstChild.setAttribute('aria-pressed', String(selected));
            if (source === 'manual') node.lastChild.setAttribute('aria-label', '关闭 ' + label);
            if (selected && lastTab !== id) node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        for (const node of remaining.values()) node.remove();
    }

    function render(data) {
        state = data;
        active = state.tabs.find(page => page.id === state.active);
        if (state.shops) renderCards(state.shops);
        renderTabs(state.tabs);
        const manual = active?.source === 'manual';
        const waiting = state.tabs.filter(page => page.waiting).length;
        tab.textContent = waiting ? '内置浏览器 待验证 ' + waiting : '内置浏览器';
        get('browserOverview').setAttribute('aria-pressed', String(!active));
        get('shopHome').hidden = Boolean(active);
        surface.hidden = !active || Boolean(active.error);
        follow.disabled = !state.tabs.some(page => page.source === 'task');
        follow.setAttribute('aria-pressed', String(state.following));
        autoReveal.checked = state.autoReveal;
        for (const node of panel.querySelectorAll('[data-nav]')) {
            node.disabled = !manual || (node.dataset.nav !== 'reload' && !active[node.dataset.nav]);
        }
        zoom.hidden = !manual;
        if (manual) {
            zoom.children[0].disabled = active.zoom <= 0.5;
            zoom.children[1].textContent = Math.round(active.zoom * 100) + '%';
            zoom.children[2].disabled = active.zoom >= 1.5;
        }
        if (document.activeElement !== address || (!newTab && lastTab !== state.active)) {
            address.value = clean(active?.url);
            newTab = false;
        }
        lastTab = state.active;
        message(active?.error);
        schedulePlace();
    }

    async function refresh(reveal = false) {
        if (reveal && panel.hidden) tab.click();
        const current = ++revision;
        try {
            const data = await api.state();
            if (current === revision) render(data);
        } catch (error) { failed(error); }
    }

    async function command(data) {
        const current = ++revision;
        try {
            const next = await api.command(data);
            if (current === revision) render(next);
        } catch (error) { failed(error); }
    }

    get('browserNavigation').onsubmit = event => {
        event.preventDefault();
        const url = address.value.trim();
        if (!url) return address.focus();
        const id = !newTab && active?.general ? active.id : undefined;
        newTab = false;
        address.blur();
        void command({ type: 'navigate', url, id });
    };
    get('browserOverview').onclick = () => command({ type: 'overview' });
    follow.onclick = () => command(state.following && active ? { type: 'select', id: active.id } : { type: 'follow' });
    autoReveal.onchange = () => {
        localStorage.setItem('browserAutoReveal', String(autoReveal.checked));
        void command({ type: 'autoReveal', enabled: autoReveal.checked });
    };
    for (const node of panel.querySelectorAll('[data-nav]')) {
        node.onclick = () => command({ type: node.dataset.nav, id: active.id });
    }
    for (const node of zoom.children) {
        node.onclick = () => {
            const step = Number(node.dataset.zoom);
            const factor = step ? Math.round(active.zoom * 10 + step) / 10 : 1;
            void command({ type: 'zoom', id: active.id, factor });
        };
    }
    function focusAddress() {
        if (panel.hidden || document.querySelector('dialog[open]')) return;
        address.focus();
        address.select();
    }
    function startTab() {
        if (panel.hidden || document.querySelector('dialog[open]')) return;
        newTab = true;
        address.value = '';
        address.focus();
    }
    get('browserNew').onclick = startTab;
    window.addEventListener('keydown', event => {
        if (panel.hidden || document.querySelector('dialog[open]')) return;
        const key = event.key.toLowerCase();
        if (key !== 'f6' && !((event.ctrlKey || event.metaKey) && ['l', 't'].includes(key))) return;
        event.preventDefault();
        if (key === 't') startTab();
        else if (key === 'f6' && document.activeElement === address && active && !surface.hidden) {
            void command({ type: 'focus', id: active.id });
        } else focusAddress();
    });
    api.onAddressFocus(focusAddress);
    api.onNewTab(startTab);
    api.onChange(refresh);
    new ResizeObserver(schedulePlace).observe(surface);
    const observer = new MutationObserver(() => {
        if (panel.hidden || document.querySelector('dialog[open]')) place();
        else schedulePlace();
    });
    for (const element of [panel, ...document.querySelectorAll('dialog, [aria-modal=true]')]) {
        observer.observe(element, { attributes: true, attributeFilter: ['hidden', 'open'] });
    }
    window.addEventListener('scroll', schedulePlace, { passive: true });
    document.addEventListener('visibilitychange', place);
    window.addEventListener('pagehide', () => { void api.place(null); });
    window.addEventListener('DOMContentLoaded', async () => {
        if (localStorage.getItem('browserAutoReveal') === 'false') await command({ type: 'autoReveal', enabled: false });
        await refresh();
    });
})();
