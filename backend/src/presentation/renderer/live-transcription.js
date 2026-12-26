(() => {
    const get = id => document.getElementById(id);
    const panel = get('liveTranscription');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const start = get('speechStart');
    const stop = get('speechStop');
    const install = get('speechInstall');
    const error = get('speechError');
    const dialog = get('speechDialog');
    const select = get('speechRecord');
    const query = get('speechQuery');
    const output = get('speechText');
    const download = get('speechExport');
    const empty = get('speechEmpty');
    const labels = {
        connecting: '连接中', listening: '转录中', silent: '暂无声音', retrying: '重连中',
        stopping: '保存中', stopped: '已停止', error: '转录异常'
    };
    const clock = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    const date = ms => new Date(ms + 28800000).toISOString().slice(0, 10);
    const stamp = ms => date(ms) + ' ' + clock.format(ms);
    const clean = text => String(text || '').replace(/\u00b7/g, ' ');
    const name = item => clean(item.shop) || '房间 ' + item.roomId;
    let monitor;
    let view;
    let pending = false;
    let record;
    let requestId = 0;

    async function request(body) {
        const res = await fetch('/api/control/live-transcription', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });
        const result = await res.json();
        if (!res.ok) throw new Error(clean(result.error) || '操作失败，请重试');
        return result;
    }

    async function control(body) {
        if (pending) return;
        pending = true;
        error.textContent = '';
        if (body.action === 'start' && get('previewGrid').hidden) get('togglePreview').click();
        render();
        try {
            view = await request(body);
        } catch (e) {
            error.textContent = e instanceof TypeError ? '总控已断开' : clean(e.message);
        } finally {
            pending = false;
            render();
        }
    }

    function row(line, keyword = '') {
        const item = document.createElement('li');
        const time = document.createElement('time');
        time.dateTime = new Date(line.startMs).toISOString();
        time.title = stamp(line.startMs) + ' 至 ' + stamp(line.endMs);
        time.textContent = clock.format(line.startMs);
        const content = document.createElement('span');
        const text = clean(line.text);
        const index = keyword ? text.toLowerCase().indexOf(keyword) : -1;
        if (index < 0) content.textContent = text;
        else {
            const mark = document.createElement('mark');
            mark.textContent = text.slice(index, index + keyword.length);
            content.append(text.slice(0, index), mark, text.slice(index + keyword.length));
        }
        item.append(time, content);
        return item;
    }

    function createCard(browser) {
        const node = document.querySelector('.preview-card[data-browser="' + browser + '"] .speech-feed');
        const button = node.querySelector('.speech-switch');
        const list = node.querySelector('ol');
        const latest = node.querySelector('.speech-latest');
        const card = { node, browser, button, list, latest };
        button.onclick = () => {
            if (card.active) void control({ action: 'stop', ids: [card.active] });
            else if (card.target) void control({ action: 'start', targets: [card.target] });
        };
        const nearBottom = () => list.scrollHeight - list.clientHeight - list.scrollTop < 12;
        list.onscroll = () => { latest.hidden = nearBottom(); };
        latest.onclick = () => {
            list.scrollTop = list.scrollHeight;
            latest.hidden = true;
        };
        new ResizeObserver(() => {
            if (latest.hidden && list.clientHeight) list.scrollTop = list.scrollHeight;
        }).observe(list);
        return card;
    }
    const cards = ['chrome', 'edge', 'firefox'].map(createCard);

    function updateDraft(card, element, text) {
        const current = element.textContent;
        if (current === text) return;
        const extra = Array.from(text.slice(current.length));
        if (!text.startsWith(current) || reducedMotion.matches || document.hidden ||
            !card.list.clientHeight || extra.length < 2 || extra.length > 24) {
            element.textContent = text;
            return;
        }
        const started = performance.now();
        const interval = Math.min(75, 260 / extra.length);
        let shown = 0;
        function type(now) {
            const count = Math.max(1, Math.floor((now - started) / interval) + 1);
            if (count > shown) {
                const addition = extra.slice(shown, count).join('');
                if (element.firstChild) element.firstChild.appendData(addition);
                else element.append(addition);
                shown = count;
                if (card.latest.hidden) card.list.scrollTop = card.list.scrollHeight;
            }
            if (count < extra.length) card.frame = requestAnimationFrame(type);
        }
        type(started);
    }

    function showLines(card, session) {
        const { list, latest } = card;
        const lines = session?.lines || [];
        const partial = session?.partial;
        const key = JSON.stringify([session?.id, lines, partial]);
        if (key === card.key) return;
        card.key = key;
        cancelAnimationFrame(card.frame);
        const follow = latest.hidden || card.previous !== session?.id;
        if (card.previous !== session?.id) list.replaceChildren();
        card.previous = session?.id;
        const top = list.scrollTop;
        const anchor = !follow && [...list.children].find(item => item.offsetTop >= top);
        const offset = anchor ? anchor.offsetTop - top : 0;
        const current = partial ? [...lines, partial] : lines;
        const first = current[0]?.startMs;
        while (list.firstChild && Number(list.firstChild.dataset.start) !== first) list.firstChild.remove();
        while (list.childElementCount > current.length) list.lastChild.remove();
        for (const [index, line] of current.entries()) {
            const draft = line === partial;
            let item = list.children[index];
            if (!item || Number(item.dataset.start) !== line.startMs) {
                const next = row(draft ? { ...line, text: '' } : line);
                next.dataset.start = line.startMs;
                if (item) item.replaceWith(next);
                else list.append(next);
                item = next;
            }
            if (draft) updateDraft(card, item.lastChild, clean(line.text));
            else if (item.classList.contains('speech-draft')) {
                item.lastChild.textContent = clean(line.text);
                item.firstChild.title = stamp(line.startMs) + ' 至 ' + stamp(line.endMs);
            }
            item.classList.toggle('speech-draft', draft);
        }
        list.scrollTop = follow ? list.scrollHeight : anchor?.isConnected ? anchor.offsetTop - offset : top;
        latest.hidden = follow || !current.length;
    }

    function render() {
        if (!view) return;
        panel.hidden = false;
        const { model, sessions } = view;
        const ready = model.state === 'ready';
        const locked = pending || !monitor;
        for (const card of cards) {
            const { browser, node, button, list } = card;
            const room = monitor?.sessions[browser];
            const saved = sessions[browser];
            const session = saved && saved.roomId === room?.roomId && !room.changed ? saved : null;
            const live = room?.state === 'ready' && !room.changed && room.roomId;
            card.active = session?.active && session.id;
            card.target = live && !card.active ? { browser, roomId: room.roomId } : null;
            const shop = clean(session?.shop || monitor?.config.shops?.[browser]) ||
                (room?.roomId ? '房间 ' + room.roomId : (window.electronAPI?.browser ? '店铺 0' : 'Chrome 0') + (cards.indexOf(card) + 1));
            node.dataset.state = session?.state || 'idle';
            const status = node.querySelector('[role=status]');
            const label = !monitor ? '已断开' : session?.message || labels[session?.state] || '';
            if (status.textContent !== label) status.textContent = label;
            status.title = label;
            button.textContent = card.active ? '停止转录' : '开始转录';
            button.setAttribute('aria-label', shop + (card.active ? ' 停止转录' : ' 开始转录'));
            button.classList.toggle('speech-stop', !!card.active);
            button.disabled = locked || session?.state === 'stopping' || (!card.active && (!card.target || !ready));
            list.setAttribute('aria-label', shop + ' 主播话术');
            node.querySelector('.speech-empty').textContent = card.active ? '等待主播说话' :
                !ready ? '等待语音模型' : live ? '尚未开始转录' : '等待直播间接入';
            showLines(card, session);
        }
        const active = cards.filter(card => card.active).length;
        const available = cards.some(card => card.target);
        const count = get('speechCount');
        const retrying = cards.filter(card => card.node.dataset.state === 'retrying').length;
        const summary = !monitor ? '总控已断开' : retrying ? retrying + ' 路重连中' :
            active ? active + ' 路转录中' : model.state === 'error' ? '模型不可用' : '';
        if (count.textContent !== summary) count.textContent = summary;
        install.hidden = ready || model.state === 'checking';
        install.disabled = locked || model.state === 'downloading';
        install.textContent = model.state === 'downloading' ? '下载中 ' + model.progress + '%' :
            model.state === 'error' ? '重新下载模型' : '下载模型 ' + model.sizeMiB + ' MiB';
        start.hidden = !install.hidden || (!!active && !available);
        start.disabled = locked || !available || !ready;
        stop.hidden = !active;
        stop.disabled = locked;
    }

    function filter() {
        if (!record) return;
        const key = query.value.trim().toLowerCase();
        const lines = record.lines.filter(line => !key || line.text.toLowerCase().includes(key));
        output.replaceChildren(...lines.map(line => row(line, key)));
        output.scrollTop = 0;
        get('speechMatches').textContent = lines.length + ' 段';
        empty.textContent = lines.length ? '' : '未找到相关话术';
    }

    function resetRecord() {
        record = null;
        query.value = '';
        query.disabled = download.disabled = true;
        get('speechRoom').textContent = get('speechMatches').textContent = '';
        output.replaceChildren();
        empty.textContent = '读取中';
    }

    async function loadRecord() {
        const token = ++requestId;
        resetRecord();
        try {
            const item = await request({ action: 'read', id: select.value });
            if (requestId !== token) return;
            record = item;
            query.disabled = download.disabled = false;
            get('speechRoom').textContent = '房间 ' + item.roomId + ' 北京时间';
            filter();
        } catch {
            if (requestId === token) empty.textContent = '读取文稿失败';
        }
    }

    async function history() {
        const token = ++requestId;
        resetRecord();
        select.replaceChildren();
        select.disabled = true;
        dialog.showModal();
        try {
            const { items } = await request({ action: 'history' });
            if (requestId !== token) return;
            if (!items.length) {
                empty.textContent = '暂无转录记录';
                return;
            }
            select.replaceChildren(...items.map(item => new Option(name(item) + '  ' + stamp(item.startedAtMs), item.id)));
            select.disabled = false;
            await loadRecord();
        } catch {
            if (requestId === token) empty.textContent = '读取记录失败';
        }
    }

    download.onclick = () => {
        if (!record) return;
        const title = name(record) + '  ' + record.roomId + '  北京时间';
        const rows = record.lines.map(line => stamp(line.startMs) + '  ' + clean(line.text));
        const url = URL.createObjectURL(new Blob(['\ufeff', [title, ...rows].join('\r\n')], { type: 'text/plain;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = '直播转录-' + stamp(record.startedAtMs).replace(/[: ]/g, '-') + '-' + record.roomId + '.txt';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
    };
    select.onchange = loadRecord;
    query.oninput = filter;
    get('speechClose').onclick = () => dialog.close();
    dialog.onclose = () => { requestId++; resetRecord(); };
    get('speechHistory').onclick = history;
    start.onclick = () => control({ action: 'start', targets: cards.map(card => card.target).filter(Boolean) });
    stop.onclick = () => control({ action: 'stop', ids: cards.map(card => card.active).filter(Boolean) });
    install.onclick = () => control({ action: 'install' });
    window.addEventListener('live:monitor', e => { monitor = e.detail; render(); });
    window.addEventListener('live:transcription', e => { view = e.detail; render(); });
    window.addEventListener('live:disconnected', () => { monitor = null; render(); });
})();
