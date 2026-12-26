(() => {
    const panel = document.getElementById('livePreview');
    const grid = document.getElementById('previewGrid');
    const live = document.getElementById('livePanel');
    const focus = document.getElementById('previewFocus');
    const toggle = document.getElementById('togglePreview');
    const count = document.getElementById('previewCount');
    const endpoint = '/api/control/live-preview';
    const clean = value => String(value ?? '').replace(/\u00b7/g, ' ');
    const clock = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    });
    let view;
    let connected = false;
    let rooms = new Map();
    let suspended = document.hidden;
    let backgroundTimer;
    try { grid.hidden = localStorage.getItem('live.preview.collapsed') === '1'; } catch {}

    function visible() {
        return connected && !suspended && !live.hidden && !panel.hidden && !grid.hidden;
    }

    function post(body, signal) {
        return fetch(endpoint, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body), signal, keepalive: body.action === 'close'
        });
    }

    function makeCard(browser) {
        const node = document.getElementById('previewTemplate').content.firstElementChild.cloneNode(true);
        node.dataset.browser = browser;
        const slot = document.createElement('div');
        slot.className = 'preview-slot';
        slot.append(node);
        grid.append(slot);
        const get = selector => node.querySelector(selector);
        const card = {
            browser, slot, node, name: get('h3'), video: get('video'), sound: get('.preview-sound'),
            expand: get('.preview-expand'), status: get('.preview-cover [role="status"]'), retry: get('.preview-retry'),
            list: get('.preview-chat'), latest: get('.preview-latest'), attempts: 0, roomId: '', session: null
        };
        const { list, latest, video } = card;
        card.sound.onclick = () => {
            const listen = video.muted;
            for (const other of cards) setMuted(other, other !== card || !listen);
            if (listen) video.play().catch(() => setMuted(card, true));
        };
        card.retry.onclick = () => {
            clearTimeout(card.timer);
            card.timer = null;
            updateCard(card);
        };
        card.expand.onclick = () => {
            if (focus.open) return focus.close();
            focus.append(node);
            focus.setAttribute('aria-label', card.name.textContent);
            focus.showModal();
            card.expand.focus();
            setButtons(card);
            list.scrollTop = list.scrollHeight;
        };
        latest.onclick = () => {
            list.scrollTop = list.scrollHeight;
            latest.hidden = true;
        };
        list.addEventListener('scroll', () => { latest.hidden = nearBottom(list); }, { passive: true });
        new ResizeObserver(() => {
            if (latest.hidden) list.scrollTop = list.scrollHeight;
        }).observe(list);
        return card;
    }
    const cards = ['chrome', 'edge', 'firefox'].map(makeCard);

    function setButtons(card) {
        const sound = card.video.muted ? '开启声音' : '静音';
        const expand = focus.contains(card.node) ? '退出放大' : '放大画面';
        for (const [button, label] of [[card.sound, sound], [card.expand, expand]]) {
            button.title = label;
            button.setAttribute('aria-label', card.name.textContent + ' ' + label);
        }
    }

    function setMuted(card, muted) {
        card.video.muted = muted;
        card.sound.setAttribute('aria-pressed', String(!muted));
        setButtons(card);
    }

    function nearBottom(list) {
        return list.scrollHeight - list.scrollTop - list.clientHeight < 16;
    }

    function showComments(card, comments) {
        const { list, latest } = card;
        const key = JSON.stringify(comments);
        if (card.lastChat === key) return;
        card.lastChat = key;
        const follow = !list.childElementCount || nearBottom(list);
        const top = list.scrollTop;
        const anchor = follow ? null : [...list.children].find(item => item.offsetTop >= top);
        const offset = anchor ? anchor.offsetTop - top : 0;
        const rows = document.createDocumentFragment();
        for (const message of comments.slice(0, 50).reverse()) {
            const row = document.createElement('li');
            const author = document.createElement('b');
            const time = document.createElement('time');
            const content = document.createElement('p');
            row.dataset.key = message.commentId || String(message.timestampMs);
            author.textContent = clean(message.userNickname || '神秘观众');
            content.textContent = clean(message.content);
            const date = new Date(message.timestampMs);
            if (Number.isFinite(date.getTime())) time.textContent = clock.format(date);
            row.append(author, time, content);
            rows.append(row);
        }
        list.replaceChildren(rows);
        const target = anchor && [...list.children].find(item => item.dataset.key === anchor.dataset.key);
        list.scrollTop = follow ? list.scrollHeight : target ? target.offsetTop - offset : top;
        latest.hidden = follow || nearBottom(list);
    }

    function state(card, value, text) {
        card.node.dataset.state = value;
        card.status.textContent = text;
        card.retry.hidden = value !== 'failed';
        card.sound.disabled = value !== 'playing' || !card.video.srcObject?.getAudioTracks().length;
        const playing = cards.filter(item => item.node.dataset.state === 'playing').length;
        count.textContent = playing ? playing + ' 路播放中' : '';
    }

    function release(card) {
        clearTimeout(card.timer);
        card.timer = null;
        const session = card.session;
        if (!session) return;
        card.session = null;
        clearInterval(session.watch);
        session.cancel.abort();
        session.pc?.close();
        setMuted(card, true);
        card.video.onplaying = null;
        card.video.srcObject = null;
        if (session.sent) void post({ ...session.key, action: 'close' }).catch(() => {});
    }

    function retry(card, session, message) {
        if (card.session !== session) return;
        release(card);
        state(card, 'failed', message || '画面中断');
        const delay = Math.min(30000, 2500 * 2 ** Math.min(4, card.attempts++));
        card.timer = setTimeout(() => {
            card.timer = null;
            updateCard(card);
        }, delay);
    }

    async function connect(card) {
        const { browser, roomId, video } = card;
        if (!window.RTCPeerConnection || !window.crypto?.randomUUID) {
            state(card, 'unsupported', window.electronAPI?.browser ? '暂不支持直播预览' : '请用 Chrome 打开总控');
            return;
        }
        const session = card.session = {
            key: { browser, roomId, id: crypto.randomUUID() }, cancel: new AbortController()
        };
        const active = () => card.session === session;
        state(card, 'connecting', '连接中');
        try {
            const pc = session.pc = new RTCPeerConnection({ iceServers: [] });
            const stream = new MediaStream();
            video.muted = true;
            video.srcObject = stream;
            pc.ontrack = ({ track }) => {
                if (!active()) return;
                stream.addTrack(track);
                track.onended = () => retry(card, session);
                if (track.kind === 'audio' && card.node.dataset.state === 'playing') card.sound.disabled = false;
            };
            pc.onconnectionstatechange = () => {
                if (['closed', 'failed'].includes(pc.connectionState)) retry(card, session);
            };
            let frames = 0;
            let deadline = Date.now() + 22000;
            video.onplaying = () => {
                if (!active() || !video.videoWidth) return;
                card.attempts = 0;
                state(card, 'playing', '播放中');
            };
            session.watch = setInterval(() => {
                const current = video.getVideoPlaybackQuality().totalVideoFrames;
                if (current > frames && video.videoWidth && !video.paused) {
                    frames = current;
                    deadline = Date.now() + 6500;
                    if (card.node.dataset.state !== 'playing') video.onplaying();
                }
                if (Date.now() > deadline) retry(card, session);
            }, 1600);
            for (const kind of ['video', 'audio']) pc.addTransceiver(kind, { direction: 'recvonly' });
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            if (!active()) return;
            session.sent = true;
            const response = await post({ ...session.key, action: 'open', offer: offer.sdp }, session.cancel.signal);
            const result = await response.json();
            if (!active()) return;
            if (!response.ok || !result.answer) return retry(card, session, clean(result.error));
            await pc.setRemoteDescription({ type: 'answer', sdp: result.answer });
            if (active()) await video.play();
        } catch {
            retry(card, session, '连接失败');
        }
    }

    function updateCard(card) {
        const session = view?.sessions?.[card.browser];
        const roomId = session && !session.changed && !['idle', 'stopping', 'error'].includes(session.state)
            ? session.roomId : '';
        const room = rooms.get(roomId);
        const name = clean(view?.config.shops?.[card.browser] || room?.shopName || roomId || '待指定店铺');
        if (card.name.textContent !== name) {
            card.name.textContent = card.name.title = name;
            card.video.setAttribute('aria-label', name + ' 直播画面');
            setButtons(card);
        }
        if (card.roomId !== roomId) {
            release(card);
            card.attempts = 0;
            card.roomId = roomId;
            if (focus.contains(card.node)) focus.close();
            showComments(card, []);
        }
        if (visible()) showComments(card, room?.recentComments ?? []);
        const ready = roomId && (session.state === 'ready' || (session.state === 'loading' && card.session));
        if (!visible() || !ready) {
            release(card);
            const label = !connected ? '总控已断开' : session?.state === 'error' ? '接入异常' :
                !session || session.state === 'idle' ? '待启动' : session.state === 'waiting' ? '等待开播' : '等待接入';
            state(card, 'idle', label);
            return;
        }
        if (!card.session && !card.timer) void connect(card);
    }

    function sync() {
        if (!visible() && focus.open) focus.close();
        toggle.setAttribute('aria-expanded', String(!grid.hidden));
        toggle.querySelector('span').textContent = grid.hidden ? '展开' : '收起';
        for (const card of cards) updateCard(card);
    }

    focus.addEventListener('close', () => {
        const card = cards.find(item => focus.contains(item.node));
        if (!card) return;
        card.slot.append(card.node);
        setButtons(card);
        card.list.scrollTop = card.list.scrollHeight;
        if (visible()) card.expand.focus({ preventScroll: true });
    });
    focus.addEventListener('click', event => {
        if (event.target === focus) focus.close();
    });
    toggle.addEventListener('click', () => {
        grid.hidden = !grid.hidden;
        try { localStorage.setItem('live.preview.collapsed', grid.hidden ? '1' : '0'); } catch {}
        sync();
    });
    window.addEventListener('live:monitor', event => {
        view = event.detail;
        connected = true;
        panel.hidden = !view.preview;
        sync();
    });
    window.addEventListener('live:rooms', event => {
        rooms = new Map(event.detail.map(room => [String(room.roomId), room]));
        if (visible()) for (const card of cards) updateCard(card);
    });
    window.addEventListener('live:disconnected', () => {
        connected = false;
        rooms.clear();
        for (const card of cards) showComments(card, []);
        sync();
    });
    new MutationObserver(sync).observe(live, { attributes: true, attributeFilter: ['hidden'] });
    document.addEventListener('visibilitychange', () => {
        clearTimeout(backgroundTimer);
        if (document.hidden) {
            backgroundTimer = setTimeout(() => { suspended = true; sync(); }, 12000);
        } else {
            suspended = false;
            sync();
        }
    });
    window.addEventListener('pagehide', () => { suspended = true; sync(); });
    window.addEventListener('pageshow', () => { suspended = document.hidden; sync(); });
})();
