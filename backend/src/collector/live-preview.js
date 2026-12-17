const { browsers, roomPattern, LiveMonitorError } = require('./live-settings');

function validOffer(offer) {
    if (typeof offer !== 'string' || !offer.startsWith('v=0\r\n') || offer.length > 28000) return false;
    // 总控先发纯接收描述，由专用 Chrome 提供本机候选地址，禁止从请求指定传输目标。
    const lines = offer.split('\r\n');
    for (const line of lines) {
        if (/[\r\n\0]|candidate|ice-lite|sendrecv|sendonly/i.test(line)) return false;
        if (/^a=rtcp:/i.test(line) && line !== 'a=rtcp:9 IN IP4 0.0.0.0') return false;
        if (/^c=/i.test(line) && line !== 'c=IN IP4 0.0.0.0') return false;
        if (/^o=/i.test(line) && !/^o=- \d+ \d+ IN IP4 127\.0\.0\.1$/.test(line)) return false;
    }
    const media = lines.filter(line => line.startsWith('m='));
    return media.length === 2 && ['audio', 'video'].every(kind => media.some(line =>
        line.startsWith('m=' + kind + ' 9 UDP/TLS/RTP/SAVPF '))) && lines.filter(line => line === 'a=recvonly').length === 2;
}

function dataPage(page, roomId) {
    if (!page || page.isClosed()) return false;
    const url = new URL(page.url());
    return url.origin === 'https://compass.jinritemai.com' && url.pathname === '/screen/live/shop' &&
        url.searchParams.get('live_room_id') === roomId && url.searchParams.getAll('live_room_id').length === 1 &&
        url.hash === '#data';
}

// 在已核对的罗盘数据页执行。媒体轨道只在浏览器内使用，节点服务只转交会话描述。
function createPlayer(href) {
    if (location.href !== href) throw new Error();
    const clients = new Map();
    const video = () => document.querySelector('[class*="playerWrap--"] video');
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    let opened = false;
    let hideTimer;

    function hide() {
        if (!opened || clients.size || location.href !== href) return;
        const wrap = video()?.closest('[class*="playerWrap--"]');
        const close = wrap?.parentElement?.querySelector('[class*="emergeButton--"]');
        if (close?.querySelector('use[href="#icon-guanbi"]')) close.click();
        opened = false;
    }

    function close(id) {
        const client = clients.get(id);
        if (!client) return;
        clients.delete(id);
        clearInterval(client.timer);
        client.pc?.close();
        client.stream?.getTracks().forEach(track => track.stop());
        if (!clients.size) hideTimer = setTimeout(hide, 1800);
    }

    function stop() {
        for (const id of clients.keys()) close(id);
        clearTimeout(hideTimer);
        hide();
    }

    async function playerReady(client) {
        if (!video() && !opened) {
            const buttons = [...document.querySelectorAll('[class*="commentsContainer--"] button')].filter(
                el => el.textContent.trim() === '打开直播' && !el.disabled && el.getClientRects().length);
            if (buttons.length !== 1) throw new Error();
            opened = true;
            buttons[0].click();
        }
        const until = Date.now() + 12000;
        while (location.href === href && clients.get(client.id) === client && Date.now() < until) {
            const element = video();
            if (element) {
                if (opened && !element.muted) element.muted = true;
                if (element.videoWidth && element.readyState >= 2 && !element.paused) return element;
            }
            await wait(150);
        }
        throw new Error();
    }

    async function open({ id, offer }) {
        if (clients.size >= 3) return { error: 'busy' };
        if (location.href !== href || clients.has(id)) return { error: 'invalid' };
        clearTimeout(hideTimer);
        const client = { id };
        clients.set(id, client);
        try {
            const element = await playerReady(client);
            const stream = client.stream = element.captureStream();
            const pc = client.pc = new RTCPeerConnection({ iceServers: [] });
            const track = stream.getVideoTracks()[0];
            if (!track || track.readyState !== 'live') throw new Error();
            const deadline = Date.now() + 16000;
            client.timer = setInterval(() => {
                if (location.href !== href || video() !== element || track.readyState !== 'live' ||
                    (pc.connectionState !== 'connected' && Date.now() > deadline)) close(id);
            }, 1000);
            pc.onconnectionstatechange = () => {
                if (['failed', 'closed'].includes(pc.connectionState) && clients.get(id) === client) close(id);
            };
            await pc.setRemoteDescription({ type: 'offer', sdp: offer });
            for (const source of stream.getTracks()) {
                const sender = pc.addTrack(source, stream);
                if (source.kind !== 'video') continue;
                const params = sender.getParameters();
                Object.assign(params.encodings[0], {
                    maxBitrate: 850000, maxFramerate: 18, scaleResolutionDownBy: Math.max(1, element.videoHeight / 800)
                });
                await sender.setParameters(params);
            }
            await pc.setLocalDescription(await pc.createAnswer());
            if (pc.iceGatheringState !== 'complete') {
                await new Promise(resolve => {
                    const timeout = setTimeout(resolve, 2000);
                    pc.onicegatheringstatechange = () => {
                        if (pc.iceGatheringState !== 'complete') return;
                        clearTimeout(timeout);
                        resolve();
                    };
                });
            }
            const answer = pc.localDescription?.sdp;
            if (clients.get(id) !== client || location.href !== href || !answer?.includes(' typ host')) throw new Error();
            return { answer };
        } catch {
            if (clients.get(id) === client) close(id);
            return { error: 'unavailable' };
        }
    }
    return { open, close, stop };
}

function sourceHandle(run) {
    if (run.player) return run.player;
    const { page, signal } = run;
    const handle = page.evaluateHandle(createPlayer, page.url());
    run.player = handle;
    function release(frame) {
        if (frame && frame !== page.mainFrame()) return;
        page.off('framenavigated', release);
        signal.removeEventListener('abort', abort);
        if (run.player === handle) run.player = null;
        void handle.then(async player => {
            try { await player.evaluate(source => source.stop()); }
            finally { await player.dispose(); }
        }).catch(() => {});
    }
    function abort() { release(); }
    signal.addEventListener('abort', abort, { once: true });
    page.on('framenavigated', release);
    handle.catch(abort);
    return handle;
}

async function requestPreview(run, { action, browser, roomId, id, offer }, signal) {
    if (!browsers.includes(browser) || typeof roomId !== 'string' || !roomPattern.test(roomId)) {
        throw new LiveMonitorError('直播间无效');
    }
    if (action === 'close' && offer === undefined) {
        if (run?.roomId === roomId) {
            await run.player?.then(player => player.evaluate((source, key) => source.close(key), id)).catch(() => {});
        }
        return { closed: true };
    }
    if (action !== 'open' || !validOffer(offer)) throw new LiveMonitorError('无效的预览请求');
    if (run?.state !== 'ready' || run.signal.aborted || run.roomId !== roomId || !dataPage(run.page, roomId)) {
        throw new LiveMonitorError('请等待本场直播接入');
    }
    try {
        const player = await sourceHandle(run);
        signal.throwIfAborted();
        run.signal.throwIfAborted();
        const cancel = () => void player.evaluate((source, key) => source.close(key), id).catch(() => {});
        signal.addEventListener('abort', cancel, { once: true });
        try {
            const result = await player.evaluate((source, arg) => source.open(arg), { id, offer });
            if (result?.error === 'busy') throw new LiveMonitorError('预览窗口已满');
            if (!result?.answer || run.signal.aborted || signal.aborted || !dataPage(run.page, roomId)) throw new Error();
            return { answer: result.answer };
        } finally {
            signal.removeEventListener('abort', cancel);
        }
    } catch (err) {
        if (err instanceof LiveMonitorError) throw err;
        throw new LiveMonitorError('暂时无法打开直播');
    }
}

module.exports = { requestPreview };
