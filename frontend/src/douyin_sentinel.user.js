// ==UserScript==
// @name         w-小助手
// @namespace    https://github.com/xiaomingxinggit/LiveStreamingDataMonitoring
// @version      1.26.0
// @description  监控抖音电商罗盘大屏，采集千川直播业绩、推商品素材、关联商品及人群数据
// @author       LiveStreamingDataMonitoring
// @match        https://compass.jinritemai.com/screen/live/shop*
// @match        https://compass.jinritemai.com/shop*
// @match        https://qianchuan.jinritemai.com/*
// @noframes
// @updateURL    https://raw.githubusercontent.com/xiaomingxinggit/w-assistant/main/frontend/src/douyin_sentinel.user.js
// @downloadURL  https://raw.githubusercontent.com/xiaomingxinggit/w-assistant/main/frontend/src/douyin_sentinel.user.js
// @resource     vueRuntimeJs https://cdn.jsdelivr.net/npm/vue@3.5.46/dist/vue.global.prod.js
// @resource     elementPlusJs https://cdn.jsdelivr.net/npm/element-plus@2.14.8/dist/index.full.min.js
// @resource     elementPlusCss https://cdn.jsdelivr.net/npm/element-plus@2.14.8/dist/index.css
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_listValues
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_getResourceText
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-start
// ==/UserScript==

function renderCollectionStatus(status) {
    try {
        showCollectionStatus(status, 'script');
    } catch {
        // 第三方页面可能在导航时移除浮层，不影响采集与回传。
    }
}

// 油猴单文件安装，样式与 backend/src/collector/collection-status.js 保持一致。
function showCollectionStatus(status, owner) {
    if (window.self !== window.top || !document.documentElement || ![
        'https://fxg.jinritemai.com', 'https://qianchuan.jinritemai.com', 'https://compass.jinritemai.com'
    ].includes(location.origin)) return;
    const id = 'w-assistant-collection-status';
    let host = document.getElementById(id);
    if (!status) {
        if (host?.dataset.owner === owner) host.remove();
        return;
    }
    if (host && host.dataset.owner !== owner && owner !== 'browser') return;
    if (!host) {
        host = document.createElement('div');
        host.id = id;
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = `
            <style>
                :host {
                    all: initial; position: fixed; z-index: 2147483645; pointer-events: none; user-select: none;
                    width: min(264px, 100% - 24px); right: clamp(12px, 100% - 276px, 387px);
                    top: clamp(12px, 100% - 126px, 210px);
                    font: 13px/1.5 -apple-system, "Segoe UI", "Microsoft YaHei UI", sans-serif;
                    font-variant-numeric: tabular-nums; color: #142234;
                }
                section {
                    --ink: #005cbb; --accent: #087af1; padding: 12px 15px 13px; border-radius: 18px;
                    background: rgba(249,252,255,.92); backdrop-filter: blur(18px) saturate(145%);
                    border: 1px solid rgba(255,255,255,.9);
                    box-shadow: 0 8px 28px #0c244522, 0 1px 4px #0c24451a, inset 0 1px #fff;
                }
                section[data-state="waiting"], section[data-state="paused"] { --ink: #924300; --accent: #e47c0a }
                section[data-state="error"] { --ink: #a6221b; --accent: #df392f }
                header { display: flex; align-items: center; justify-content: space-between; gap: 8px }
                strong { font-size: 14px; font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
                span { display: flex; align-items: center; gap: 6px; color: var(--ink); font-weight: 600; font-size: 12px; flex: none }
                span::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--accent) }
                p { margin: 5px 0 0; color: #35475e; overflow-wrap: anywhere; display: -webkit-box;
                    -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden }
                [role=progressbar] { margin-top: 10px; height: 4px; border-radius: 4px; overflow: hidden; background: #102b5017 }
                i { display: block; height: 100%; background: var(--accent); transform-origin: left }
                @media (prefers-reduced-motion: no-preference) {
                    section { animation: enter .3s cubic-bezier(.2,.85,.3,1.12) }
                    i { transition: transform .28s cubic-bezier(.2,.85,.3,1) }
                    @keyframes enter { from { opacity: 0; transform: translateY(-5px) scale(.98) } }
                }
                @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
                    section { background: white; backdrop-filter: none; border-color: #8796a6 }
                }
            </style>
            <section role="status" aria-atomic="true">
                <header><strong></strong><span></span></header>
                <p></p>
                <div role="progressbar" aria-label="当前阶段进度" hidden><i></i></div>
            </section>`;
        document.documentElement.append(host);
    }
    host.dataset.owner = owner;
    const root = host.shadowRoot;
    const clean = text => String(text || '').replace(/\u00b7/g, ' ').trim().slice(0, 240);
    const message = clean(status.message);
    const state = status.state || 'running';
    root.querySelector('section').dataset.state = state;
    root.querySelector('strong').textContent = clean(status.title);
    const labels = { waiting: '等待中', paused: '已暂停', error: '配置失败' };
    root.querySelector('span').textContent = labels[state] || '采集中';
    root.querySelector('p').textContent = message;

    // 榜单同时给出页数和条数，末页可能未满，按条数计算。
    const counts = [...message.matchAll(/(?:^|\s)(\d+)\/(\d+)(?=\s|$)/g)].at(-1);
    const bar = root.querySelector('[role=progressbar]');
    bar.hidden = state !== 'running' || /重试/.test(message) || !counts || Number(counts[2]) === 0;
    if (!bar.hidden) {
        const fraction = Math.min(1, counts[1] / counts[2]);
        bar.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
        bar.firstElementChild.style.transform = 'scaleX(' + fraction + ')';
    }
}

function getLiveLaunchToken(hash = new URL(window.location.href).hash) {
    const match = /^#w-assistant-(?:live|products)=([\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12})$/i.exec(hash);
    return match?.[1] || '';
}

function getLiveLaunchRole(hash = new URL(window.location.href).hash) {
    if (!getLiveLaunchToken(hash)) return '';
    return /^#w-assistant-products=/i.test(hash) ? 'products' : 'metrics';
}

const liveDiscoveryKey = 'w-assistant:live:discovery';

function getLivePageRoomId(href) {
    let url;
    try { url = new URL(href); } catch { return ''; }
    if (url.origin !== 'https://compass.jinritemai.com' || url.username || url.password || url.pathname !== '/screen/live/shop') return '';
    const ids = url.searchParams.getAll('live_room_id');
    return ids.length === 1 && /^[1-9]\d{0,29}$/.test(ids[0]) ? ids[0] : '';
}

function returnOverviewRoom(roomId) {
    const params = new URL(window.location.href).searchParams;
    if (getLiveLaunchToken() || params.get('source') !== 'compass-live-overview' ||
        params.get('from_page') !== '/shop/live-overview') return false;
    const request = GM_getValue(liveDiscoveryKey);
    if (!request?.id || !request.shop || request.roomId || Date.now() >= request.expires) return false;
    const confirm = () => {
        const pending = GM_getValue(liveDiscoveryKey);
        if (pending?.id !== request.id || pending.roomId || Date.now() >= request.expires ||
            getLivePageRoomId(window.location.href) !== roomId) return;
        const name = document.querySelector('[class*="accountName--"]')?.innerText?.trim().replace(/\s+/g, ' ');
        if (!name) return setTimeout(confirm, 250);
        if (name !== request.shop) return;
        GM_setValue(liveDiscoveryKey, { ...request, roomId });
        window.close();
    };
    confirm();
    return true;
}

(async function discoverLiveRoom() {
    const origin = 'https://compass.jinritemai.com';
    const onOverview = () => window.location.origin === origin && /^\/shop\/live-overview\/?$/.test(window.location.pathname);
    const onShopHome = () => window.location.origin === origin && /^\/shop\/?$/.test(window.location.pathname);
    if (window.self !== window.top || (!onOverview() && !onShopHome())) return;

    // 罗盘切换数据视角时可能清掉启动标记，或重定向到店铺首页。只允许发起切换的标签恢复一次。
    const switchKey = 'w-assistant:live:shop';
    const marker = '#w-assistant-live=';
    let switching;
    try {
        const saved = JSON.parse(sessionStorage.getItem(switchKey) || 'null');
        sessionStorage.removeItem(switchKey);
        if (saved?.expires > Date.now() && getLiveLaunchToken(marker + saved.token) &&
            (window.location.hash === marker + saved.token || (!window.location.hash &&
                (document.referrer.startsWith(origin + '/shop/live-overview') ||
                    window.performance.getEntriesByType('navigation')[0]?.type === 'reload')))) switching = saved;
    } catch {}
    if (!switching && (!onOverview() || getLiveLaunchRole() !== 'metrics')) return;
    const token = switching?.token || getLiveLaunchToken();
    const active = () => onOverview() && getLiveLaunchToken() === token && getLiveLaunchRole() === 'metrics';
    const handshake = () => reportLiveDiscovery({ token, roomId: '', error: '' });
    const title = '直播罗盘';
    const show = (state, message) => renderCollectionStatus({ title, state, message });
    const visible = node => node && !node.closest('[hidden], [aria-hidden="true"]') && node.getClientRects().length &&
        node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false;
    const text = node => node?.innerText?.trim().replace(/\s+/g, ' ') || '';
    const shopHeader = () => document.querySelector('#compass-shop-header [class*="userName-"]') ||
        document.querySelector('#compass-shop-header .ecom-dropdown-trigger');

    function resumeSwitch() {
        if (window.location.hash && window.location.hash !== marker + token) return;
        if (onShopHome() && !switching.redirected) {
            sessionStorage.setItem(switchKey, JSON.stringify({ ...switching, redirected: true }));
            window.location.replace(origin + '/shop/live-overview' + marker + token);
        } else if (onOverview() && !window.location.hash) {
            window.history.replaceState(window.history.state, '', marker + token);
        }
    }

    async function selectShop(target) {
        const waitFor = async (find, attempts = 24) => {
            for (let i = 0; i < attempts; i++) {
                if (!active() && switching) resumeSwitch();
                if (!active()) return;
                const found = find();
                if (found) return found;
                await new Promise(resolve => setTimeout(resolve, 400));
            }
        };
        const header = await waitFor(() => {
            const node = shopHeader();
            return document.readyState !== 'loading' && visible(node) && text(node) && node;
        }, 60);
        if (!header) return '未找到当前店铺，请检查罗盘登录';
        const original = text(header);
        if (original === target) return '';
        const failed = '切换店铺失败，请检查罗盘店铺';
        const matched = () => visible(shopHeader()) && text(shopHeader()) === target;
        if (switching) return await waitFor(matched, 12) ? '' : failed;

        show('waiting', '正在切换店铺');
        const menu = () => [...document.querySelectorAll('[class*="dropDownWrapper-"] [class*="switchAccount-"]')]
            .find(node => visible(node) && text(node) === '切换数据视角');
        if (!menu()) header.click();
        let item = await waitFor(menu, 3);
        if (!item && active() && header.isConnected) {
            header.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
            item = await waitFor(menu);
        }
        if (!item) return '未找到切换数据视角，请检查店铺权限';
        item.click();
        const dialog = await waitFor(() => [...document.querySelectorAll('[role="dialog"]')].find(node =>
            visible(node) && text(node).includes('请选择店铺') && node.querySelector('[class*="index_roleItem__"]')));
        if (!dialog) return '指定店铺不可用，请检查店铺授权';

        const check = await handshake();
        if (!active() || !check?.accepted || check.shop !== target) return;
        if (text(shopHeader()) !== original) return failed;
        const choices = [...dialog.querySelectorAll('[class*="index_roleItem__"]')].filter(row =>
            visible(row) && text(row.querySelector('[class*="index_introName__"]')) === target);
        if (choices.length > 1) return '指定店铺重名，请在罗盘手动切换';
        const choice = choices[0];
        if (!choice || !text(choice).includes('正常营业') || choice.matches('[disabled], [aria-disabled="true"]')) {
            return '指定店铺不可用，请检查店铺授权和营业状态';
        }
        switching = { token, shop: target, expires: Date.now() + 45000 };
        sessionStorage.setItem(switchKey, JSON.stringify(switching));
        choice.click();
        const confirmed = await waitFor(matched, 36);
        if (active()) sessionStorage.removeItem(switchKey);
        return confirmed ? '' : failed;
    }

    function currentRoom() {
        const shop = text(shopHeader());
        if (!shop) return;
        // 概览下方的直播间列表也会列出合作主播，不能拿它判定本店在播。
        const section = [...document.querySelectorAll('[class*="livingContainer-"]')].find(visible);
        if (!section) {
            const last = document.querySelector('[class*="lastRoomContainer-"]');
            if (visible(last) && /近一场直播|未开播|暂无直播/.test(text(last))) return { shop, waiting: true };
            return;
        }
        if (!text(section).includes('正在直播')) return;
        const buttons = [...section.querySelectorAll('button, a[href]')].filter(node => {
            if (!visible(node) || node.disabled || text(node) !== '大屏') return false;
            const card = node.closest('[class*="card-"]');
            return card && text(card).includes('直播中') && text(card.querySelector('[class*="nickname-"]')) === shop;
        });
        if (buttons.length > 1) return { shop, error: '发现多个本店直播间，请指定房间号' };
        if (buttons.length === 1) return { shop, button: buttons[0] };
        if ([...section.querySelectorAll('[class*="nickname-"]')].some(visible)) {
            return { shop, error: '未匹配本店直播账号，请指定房间号' };
        }
    }

    async function resolveRoom({ button, shop }) {
        if (button.href) return getLivePageRoomId(button.href);
        const id = button.dataset.liveRoomId || button.dataset.roomId;
        if (id) return /^[1-9]\d{0,29}$/.test(id) ? id : '';

        // 罗盘在新标签生成大屏 URL。只有本次点击且店名一致的新标签才能交还房间号。
        const request = { id: crypto.randomUUID(), shop, expires: Date.now() + 25000 };
        GM_setValue(liveDiscoveryKey, request);
        try {
            button.click();
            while (active() && Date.now() < request.expires) {
                await new Promise(resolve => setTimeout(resolve, 250));
                const result = GM_getValue(liveDiscoveryKey);
                if (result?.id !== request.id) return '';
                if (/^[1-9]\d{0,29}$/.test(result.roomId)) return result.roomId;
            }
            return '';
        } finally {
            if (GM_getValue(liveDiscoveryKey)?.id === request.id) GM_deleteValue(liveDiscoveryKey);
        }
    }

    try {
        const launch = await handshake();
        if (!launch?.accepted) return;
        if (switching) {
            if (launch.shop !== switching.shop) return;
            resumeSwitch();
        }
        if (!active()) return;
        if (launch.shop) {
            const failure = await selectShop(launch.shop);
            if (failure === undefined || !active()) return;
            if (failure) {
                show('error', failure);
                await reportLiveDiscovery({ token, roomId: '', error: failure });
                return;
            }
        }
        show('waiting', '正在查找本店直播间');
        const deadline = Date.now() + 40000;
        let previous, error = '未找到直播概览，请检查登录和店铺';
        while (active() && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 800));
            if (!active()) return;
            if (document.readyState === 'loading' || !document.body) continue;
            const current = currentRoom();
            const stable = current && current.shop === previous?.shop && current.button === previous.button &&
                current.waiting === previous.waiting && current.error === previous.error;
            previous = current;
            if (!stable) continue;
            if (launch.shop && current.shop !== launch.shop) {
                error = '当前店铺已变更，请重新启动';
                break;
            }
            const assignment = launch.shop ? { shop: current.shop } : {};
            if (current.waiting) {
                const result = await reportLiveDiscovery({ token, waiting: true, ...assignment });
                if (!result?.accepted || !active()) return;
                show('waiting', '本店未开播，等待开播');
                await new Promise(resolve => setTimeout(resolve, 30000));
                if (active()) window.location.reload();
                return;
            }
            if (current.error) {
                error = current.error;
                break;
            }
            const roomId = await resolveRoom(current);
            if (!active()) return;
            if (!roomId) {
                error = '无法识别本店大屏，请指定房间号';
                break;
            }
            if (launch.shop && text(shopHeader()) !== launch.shop) {
                error = '当前店铺已变更，请重新启动';
                break;
            }
            const result = await reportLiveDiscovery({ token, roomId, error: '', ...assignment });
            if (!active()) return;
            if (result?.accepted) window.location.replace(origin + '/screen/live/shop?live_room_id=' + roomId + marker + token);
            else show('error', '总控未确认直播间');
            return;
        }
        if (!active()) return;
        show('error', error);
        await reportLiveDiscovery({ token, roomId: '', error });
    } catch {
        if (active()) show('error', '查找直播间失败，请检查总控连接');
    }
})();

function localCommandUrl(pathname) {
    try {
        const base = new URL(GM_getValue('backend_url', 'http://127.0.0.1:28888'));
        if (!['127.0.0.1', 'localhost'].includes(base.hostname) || !['http:', 'https:'].includes(base.protocol)
            || base.username || base.password) return '';
        return new URL(pathname, base.origin).href;
    } catch { return ''; }
}

function postLocalCommand(url, data) {
    return new Promise((resolve, reject) => GM_xmlhttpRequest({
        method: 'POST', url, headers: { 'Content-Type': 'application/json', 'X-W-Assistant-Client': '1' },
        data: JSON.stringify(data), anonymous: true, redirect: 'error', timeout: 4500,
        onload(response) {
            if (response.status !== 200 || (response.finalUrl && response.finalUrl !== url)) return reject();
            try { resolve(JSON.parse(response.responseText)); } catch { reject(); }
        },
        onerror: reject, ontimeout: reject, onabort: reject
    }));
}

async function reportLiveDiscovery(report) {
    const url = localCommandUrl('/api/sentinel/live-monitor');
    if (url) return postLocalCommand(url, report);
}

const startCollectionCommands = ({ kind, label, active, handlers, launch, onStream }) => {
    if (typeof GM_xmlhttpRequest !== 'function' || typeof crypto === 'undefined' || !crypto.randomUUID) return;
    let peer;
    let polling = false;
    let stopped = false;
    const clean = (value, limit) => String(value || '').replace(/[\u0000-\u001f\u007f\u00b7]/g, ' ').trim().slice(0, limit);

    const endpoint = () => localCommandUrl('/api/sentinel/commands/poll');

    function launchPendingJob(channel) {
        const launch = channel?.afterReport;
        if (!launch) return;
        channel.afterReport = null;
        launch();
    }

    async function execute(channel, command) {
        if (!command || typeof command.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(command.id)
            || channel.working || channel.receipt) return;
        const previous = channel.completed.get(command.id);
        if (previous) {
            channel.receipt = previous;
            return;
        }
        channel.working = true;
        let result;
        try {
            if (typeof command.action !== 'string' || !Object.hasOwn(handlers, command.action)) throw new Error('此页面不支持该指令');
            const { message, afterReport } = await handlers[command.action]();
            result = { id: command.id, status: 'succeeded', message: clean(message, 160) };
            channel.afterReport = afterReport;
        } catch (error) {
            result = { id: command.id, status: 'failed', message: clean(error?.message, 160) || '指令执行失败' };
        } finally {
            channel.working = false;
        }
        channel.completed.set(command.id, result);
        if (channel.completed.size > 100) channel.completed.delete(channel.completed.keys().next().value);
        channel.receipt = result;
        if (peer === channel) void poll();
        else launchPendingJob(channel);
    }

    async function poll() {
        if (stopped || polling) return;
        const url = endpoint();
        if (peer?.url !== url) {
            launchPendingJob(peer);
            peer = url ? { url, clientId: crypto.randomUUID(), clientKey: crypto.randomUUID(), completed: new Map() } : null;
        }
        if (!peer || (!active() && !peer.receipt)) return;
        const channel = peer;
        const receipt = channel.receipt;
        polling = true;
        let reply;
        try {
            reply = await postLocalCommand(url, {
                clientId: channel.clientId, clientKey: channel.clientKey, kind, label: clean(label(), 120),
                launch: launch?.status(channel.clientId),
                actions: active() ? Object.keys(handlers) : [], ...(receipt ? { receipt } : {})
            });
            if (receipt && typeof reply?.receiptAccepted === 'boolean') channel.receipt = null;
        } catch {
            // Keep the receipt for the next poll if the local collector was unreachable.
        } finally {
            polling = false;
            if (receipt) launchPendingJob(channel);
        }
        if (!stopped && reply && active() && endpoint() === url) {
            if (onStream && !onStream(reply.streamAccepted, channel)) return;
            launch?.onReply(reply);
            if (!stopped && reply.command) void execute(channel, reply.command);
        }
    }

    const timer = setInterval(poll, 2000);
    return () => {
        stopped = true;
        clearInterval(timer);
    };
};

(function () {
    'use strict';

    const browserWindow = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
    const roomId = getLivePageRoomId(window.location.href);
    if (!roomId || browserWindow.self !== browserWindow.top) return;
    // 第二份脚本启动时，首份脚本可能已清除启动标记，不能再当作手动页注册。
    const collectorKey = Symbol.for('w-assistant:live:collector');
    if (browserWindow[collectorKey]) return;
    browserWindow[collectorKey] = true;
    if (returnOverviewRoom(roomId)) return;
    const launch = liveLaunch();
    let retired = false;
    let streamChannel;
    const productsOnly = launch?.role === 'products';
    const metricsOnly = launch?.role === 'metrics';
    const roleLabel = productsOnly ? '商品列表' : metricsOnly ? '直播指标' : '';

    function liveLaunch() {
        const key = 'w-assistant:live:tab';
        let token = getLiveLaunchToken();
        let role = token && getLiveLaunchRole(window.location.hash);
        let previousClientId;
        let productsRequestId = '';
        let recovered = false;
        try {
            if (!token && window.performance?.getEntriesByType('navigation')[0]?.type === 'reload') {
                const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
                if (saved?.roomId === roomId) {
                    token = getLiveLaunchToken('#w-assistant-live=' + saved.token);
                    role = saved.role === 'products' ? 'products' : 'metrics';
                    previousClientId = saved.clientId;
                    productsRequestId = saved.productsRequestId || '';
                    recovered = saved.recovered === true;
                }
            }
            if (!token) sessionStorage.removeItem(key);
        } catch {}
        if (!token) return;
        let clientId = previousClientId;
        function persist() {
            try {
                sessionStorage.setItem(key, JSON.stringify({ token, roomId, clientId, role, productsRequestId, recovered }));
                return true;
            } catch { return false; }
        }
        persist();
        // 先交还罗盘的原生页签路由，避免页面初始化时丢掉商品页签。
        try {
            const clean = new URL(window.location.href);
            clean.hash = role === 'products' ? 'product' : 'data';
            window.history.replaceState(window.history.state, '', clean.href);
        } catch {}
        return {
            role,
            status(currentClientId) {
                if (clientId !== currentClientId) {
                    clientId = currentClientId;
                    persist();
                }
                const ready = role === 'products'
                    ? hasCurrentProductPreset() || Boolean(findProductTab())
                    : hasCurrentCompassPreset() || Boolean(document.querySelector('[class*="topBtn--"] > [class*="config--"]'));
                return { protocol: 2, token, roomId, role, previousClientId, ready };
            },
            onReply(reply) {
                if (role === 'products') {
                    const list = state.productCollection;
                    if (!recovered && !reply.command && list.configurationReady && !list.awaitingInitial
                        && Date.now() - list.lastReportObservedAt >= 90000 && !activeBatch && !state.pendingQueue.length
                        && state.latestResponses.get('baseInfo')?.payload?.liveStatus === 2
                        && window.location.hash === '#product' && !findMetricDialog()) {
                        recovered = true;
                        if (persist()) window.location.reload();
                    }
                    return;
                }
                if (reply.openProducts !== true) return;
                const requestId = reply.openProductsId || token;
                if (productsRequestId === requestId) return;
                productsRequestId = requestId;
                persist();
                try {
                    const url = 'https://compass.jinritemai.com/screen/live/shop?live_room_id=' + roomId;
                    GM_openInTab(url + '#w-assistant-products=' + token, { active: false, insert: true });
                } catch {
                    setProductPresetStatus('error', '无法打开商品页，请检查油猴授权');
                }
            }
        };
    }

    function isActiveLivePage() {
        return !retired && getLivePageRoomId(window.location.href) === roomId;
    }

    // =========================================================================
    // 1. 系统配置与运行时状态
    // =========================================================================
    const CONFIG = {
        version: '1.26.0',
        backendUrl: GM_getValue('backend_url', 'http://127.0.0.1:28888'),
        heartbeatIntervalMs: 3000,
        retryDelayMs: 1000,
        maxBatchSize: 30,
        maxQueueSize: 500,
        productReportIntervalMs: 60 * 60 * 1000,
        debug: true
    };

    const state = {
        connected: false,
        heartbeatInFlight: false,
        shopName: '',
        responseCount: 0,
        capturedCount: 0,
        sentCount: 0,
        latestResponses: new Map(),
        pendingQueue: [],
        lastHeartbeatTs: 0,
        liveDataSince: 0,
        productCollection: {
            active: false,
            startedAt: 0,
            nextReportAt: 0,
            awaitingInitial: false,
            reportSequence: 0,
            lastReportedId: '',
            lastReportObservedAt: 0,
            configurationReady: false,
            latestEnvelope: null
        }
    };

    function log(...args) {
        if (CONFIG.debug) {
            console.log('[Sentinel 哨兵]', ...args);
        }
    }

    // =========================================================================
    // 2. 数据清洗与规范化工具 (清洗 U+00B7 中圆点，统一单位)
    // =========================================================================
    function sanitizeText(value) {
        if (typeof value !== 'string') return value || '';
        return value.replace(/\u00B7/g, ' ').trim();
    }

    function firstNonEmptyValue(...values) {
        return values.find(value => value !== null && value !== undefined && String(value).trim() !== '') ?? '';
    }

    function parsePriceCentsToYuan(centsVal) {
        if (typeof centsVal !== 'number') {
            centsVal = Number(centsVal) || 0;
        }
        return Number((centsVal / 100).toFixed(2));
    }

    function unwrapMetricValue(value) {
        let current = value;
        for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
            if (Object.prototype.hasOwnProperty.call(current, 'value')) current = current.value;
            else if (Object.prototype.hasOwnProperty.call(current, 'num_value')) current = current.num_value;
            else break;
        }
        const numeric = Number(current);
        return current !== '' && current !== null && current !== undefined && Number.isFinite(numeric) ? numeric : null;
    }

    function productMetricValue(row, name) {
        const collections = [row.index_data, row.metric_data, row.metrics, row.data];
        const direct = [row[name], ...collections.map(collection =>
            collection && !Array.isArray(collection) ? collection[name] : undefined
        )];
        for (const candidate of direct) {
            const value = unwrapMetricValue(candidate);
            if (value !== null) return value;
        }
        for (const collection of collections.filter(Array.isArray)) {
            const item = collection.find(entry =>
                [entry?.index_name, entry?.field, entry?.key, entry?.name].includes(name)
            );
            const value = unwrapMetricValue(item);
            if (value !== null) return value;
        }
        return null;
    }

    // =========================================================================
    // 3. 抖音电商罗盘专属协议解析器
    // =========================================================================
    const CompassParser = {
        parseLiveBaseInfo: function (json) {
            const data = json.data;
            if (!data) return null;

            const shopName = sanitizeText(data.nickname || '');
            if (shopName) state.shopName = shopName;

            return {
                eventType: 'ROOM_BASE_INFO',
                roomId,
                shopName: shopName,
                appPlatform: sanitizeText(data.app_platform || '抖音'),
                isEcomRoom: Boolean(data.is_ecom_room),
                liveStartTime: data.live_start_time || '',
                liveStartTs: Number(data.live_start_ts || 0),
                liveStatus: Number(data.live_status || 0),
                liveStatusText: data.live_status === 2 ? '正在直播' : '未开播',
                avatarUri: data.avatar_uri || '',
                serverCurTime: data.server_cur_time || ''
            };
        },

        parseCoreData: function (json) {
            const data = json.data;
            if (!data) return null;

            const items = Array.isArray(data.core_data) ? data.core_data : [];
            const findItem = (name) => items.find(item => item.index_name === name);
            const getNum = (name) => {
                const item = findItem(name);
                return item && item.value && typeof item.value.value === 'number' ? item.value.value : 0;
            };
            const getOptionalNum = (name) => {
                const item = findItem(name);
                return item && item.value && typeof item.value.value === 'number' ? item.value.value : null;
            };

            const totalPayCents = data.pay_amt?.value ?? getNum('pay_amt');
            const totalPayAllCents = data.pay_amt_all?.value ?? totalPayCents;
            const statCostCents = getOptionalNum('stat_cost');
            const gpmCents = getOptionalNum('gpm');

            const formatRatio = (val) => val !== null && val !== undefined ? Number(val.toFixed(6)) : null;
            const watchPayRatio = getOptionalNum('watch_pay_ucnt_ratio');

            return {
                eventType: 'CORE_METRICS',
                roomId,
                shopName: state.shopName,
                indexSelected: items.map(item => String(item?.index_name || '')).filter(Boolean),
                // 用户要求的 8 个指标 (显式单位)
                gpm_amount_yuan: gpmCents !== null ? parsePriceCentsToYuan(gpmCents) : null,
                watch_pay_ucnt_ratio: formatRatio(watchPayRatio),
                watch_to_pay_ratio: formatRatio(watchPayRatio),
                avg_watch_duration_seconds: getOptionalNum('avg_watch_duration') !== null ? Math.round(getOptionalNum('avg_watch_duration')) : null,
                ad_cost_yuan: statCostCents !== null ? parsePriceCentsToYuan(statCostCents) : null,
                old_fans_pay_ucnt_ratio: formatRatio(getOptionalNum('old_fans_pay_ucnt_ratio')),
                interact_watch_ucnt_ratio: formatRatio(getOptionalNum('interact_watch_ucnt_ratio')),
                follow_anchor_watch_ucnt_ratio: formatRatio(getOptionalNum('follow_anchor_watch_ucnt_ratio')),
                real_refund_amt_ratio: formatRatio(getOptionalNum('real_refund_amt_ratio')),
                // 基础大盘字段
                gmv_amount_yuan: parsePriceCentsToYuan(totalPayCents),
                gmv_amount_all_yuan: parsePriceCentsToYuan(totalPayAllCents),
                online_viewers_count: getNum('current_cnt') || 0,
                pay_users_count: getNum('pay_ucnt') || 0,
                pay_combo_orders_count: getNum('pay_combo_cnt') || 0
            };
        },

        parseProductExplainDetail: function (json) {
            const data = json.data;
            if (!data) return null;

            const payCents = data.pay_amt?.value || 0;
            const clickTrend = Array.isArray(data.click_data?.trend) ? data.click_data.trend.map(point => ({
                timeDisplay: point.horizontal || '',
                timestamp: point.date_time || 0,
                clickCount: point.vertical || 0
            })) : [];

            return {
                eventType: 'EXPLAINING_PRODUCT',
                roomId,
                productId: String(data.product_id || ''),
                productName: sanitizeText(data.product_name || ''),
                productImg: data.product_img || '',
                isExplaining: Boolean(data.explaining),
                product_pay_amount_yuan: parsePriceCentsToYuan(payCents),
                product_pay_orders_count: Number(data.pay_combo_cnt?.value || 0),
                product_stock_count: Number(data.stock_cnt?.value || 0),
                recentFiveMinClickCount: Number(data.click_data?.product_click_cnt?.value || 0),
                clickTrend: clickTrend
            };
        },

        parseProductList: function (json, requestUrl) {
            const data = json.data;
            if (!data) return null;
            const rows = data.data_result ?? data.product_list ?? data.products;
            if (!Array.isArray(rows)) return null;
            if (!rows.length) {
                const total = data.page_result?.total ?? data.page_result?.total_cnt ?? data.total_cnt;
                if (!productsOnly || !(total === 0 || total === '0')) return null;
            }

            const ratio = value => value === null ? null : Number(value.toFixed(6));
            const products = rows.map((row, index) => {
                const info = row.product_info ?? row.product ?? row.base_info ?? {};
                const payCents = productMetricValue(row, 'pay_amt');
                const gpmCents = productMetricValue(row, 'gpm');
                return {
                    productId: String(row.product_id ?? row.id ?? info.product_id ?? info.id ?? ''),
                    productName: sanitizeText(firstNonEmptyValue(
                        row.product_name, row.name, row.title, row.product_title, row.goods_name,
                        info.product_name, info.name, info.title, info.product_title, info.goods_name
                    )),
                    productImg: firstNonEmptyValue(
                        row.product_img, row.image_url, row.image_uri, row.img,
                        info.product_img, info.image_url, info.image_uri, info.img
                    ),
                    cartIndex: Number(firstNonEmptyValue(
                        row.shop_cart_num, row.room_cart_num, row.cart_index, row.product_rank,
                        info.shop_cart_num, info.room_cart_num, info.cart_index, info.product_rank, index + 1
                    )),
                    product_pay_amount_yuan: payCents === null ? null : parsePriceCentsToYuan(payCents),
                    product_show_users_count: productMetricValue(row, 'product_show_ucnt'),
                    product_click_users_count: productMetricValue(row, 'product_click_ucnt'),
                    product_show_click_users_ratio: ratio(productMetricValue(row, 'product_show_click_ucnt_ratio')),
                    product_click_pay_users_ratio: ratio(productMetricValue(row, 'product_click_pay_ucnt_ratio')),
                    product_gpm_amount_yuan: gpmCents === null ? null : parsePriceCentsToYuan(gpmCents)
                };
            });

            const query = requestUrl?.searchParams;
            const pageResult = data.page_result || {};
            const headSelected = Array.isArray(data.data_head) ? data.data_head
                .map(item => item?.index_name ?? item?.field ?? item?.key)
                .filter(Boolean) : [];
            const selectedValue = data.index_selected ??
                (headSelected.length > 0 ? headSelected : query?.get('index_selected') ?? '');
            const indexSelected = Array.isArray(selectedValue) ? selectedValue.map(String) :
                String(selectedValue).split(',').map(item => item.trim()).filter(Boolean);
            const sortField = String(data.sort_field ?? query?.get('sort_field') ?? '');
            const rawAscending = data.is_asc ?? query?.get('is_asc');
            const order = sortField ? (rawAscending === true || rawAscending === 1 ||
                String(rawAscending).toLowerCase() === 'true' || String(rawAscending) === '1' ? 'asc' : 'desc') : '';

            return {
                eventType: 'PRODUCT_LIST',
                roomId,
                shopName: state.shopName,
                products,
                page: {
                    current: Number(pageResult.page_no ?? pageResult.current ?? data.page_no ?? query?.get('page_no') ?? 0),
                    size: Number(pageResult.page_size ?? pageResult.size ?? data.page_size ?? query?.get('page_size') ?? products.length),
                    total: Number(pageResult.total ?? pageResult.total_cnt ?? data.total_cnt ?? products.length)
                },
                sort: { field: sortField, order },
                indexSelected
            };
        },

        parseComments: function (json) {
            const data = json.data;
            if (!data || !Array.isArray(data.comments) || data.comments.length === 0) return null;

            const comments = data.comments.map(c => ({
                commentId: String(c.id || c.cid || ''),
                userNickname: sanitizeText(c.user?.nickname || c.nickname || '神秘观众'),
                content: sanitizeText(c.content || c.text || ''),
                timestampMs: Number(c.create_time || Date.now())
            }));

            return {
                eventType: 'LIVE_COMMENTS',
                roomId,
                comments: comments
            };
        },

        parseCommentCluster: function (json) {
            const data = json.data;
            if (!data || !Array.isArray(data.items) || data.items.length === 0) return null;

            const clusters = data.items.map(item => ({
                keyword: sanitizeText(item.keyword || item.word || ''),
                count: Number(item.count || 0),
                ratio: Number(item.ratio || 0)
            }));

            return {
                eventType: 'COMMENT_CLUSTER',
                roomId,
                clusters: clusters
            };
        }
    };

    // =========================================================================
    // 4. 统一路由与报文分发中心
    // =========================================================================
    const captureRoutes = [
        { id: 'coreData', label: '核心指标', path: '/live_screen/core_data', parse: CompassParser.parseCoreData },
        { id: 'baseInfo', label: '直播间信息', path: '/live_screen/live_base_info', parse: CompassParser.parseLiveBaseInfo },
        { id: 'productList', label: '商品列表', path: '/live_screen/product_list', parse: CompassParser.parseProductList },
        { id: 'product', label: '讲解商品', path: '/live_screen/product_explain_detail', parse: CompassParser.parseProductExplainDetail },
        { id: 'comments', label: '互动评论', path: '/live_screen/professional/comment', parse: CompassParser.parseComments },
        { id: 'commentCluster', label: '评论聚类', path: '/live_screen/comment_cluster', parse: CompassParser.parseCommentCluster }
    ].filter(route => productsOnly ? ['productList', 'baseInfo'].includes(route.id) : !metricsOnly || route.id !== 'productList');
    const responsePreviewLimit = 12000;

    function processApiResponse(url, rawText, channel, readError = false) {
        if (!isActiveLivePage() || typeof url !== 'string') return;
        const requestUrl = new URL(url);
        const { pathname, searchParams } = requestUrl;
        const path = pathname.replace(/\/$/, '');
        const route = captureRoutes.find(candidate => path.endsWith(candidate.path));
        if (!route) return;

        const requestRoomIds = ['room_id', 'live_room_id', 'roomId'].flatMap(name => searchParams.getAll(name));
        if (requestRoomIds.some(id => id !== roomId)) return;

        const text = typeof rawText === 'string' ? rawText : '';
        const observation = {
            observedAt: Date.now(),
            channel,
            status: readError ? 'readError' : 'empty',
            preview: text.slice(0, responsePreviewLimit),
            truncated: text.length > responsePreviewLimit,
            payload: null
        };
        state.responseCount++;
        state.latestResponses.set(route.id, observation);

        try {
            if (!text) return;

            let json;
            try {
                json = JSON.parse(text);
            } catch {
                observation.status = 'invalidJson';
                return;
            }

            const responseCode = Number(json?.st ?? json?.code ?? 0);
            if (Number.isFinite(responseCode) && responseCode !== 0) {
                observation.status = 'apiError';
                observation.responseCode = responseCode;
                return;
            }

            const parsedPayload = json && typeof json === 'object' ? route.parse(json, requestUrl) : null;
            if (!parsedPayload) return;

            observation.status = 'parsed';
            observation.payload = parsedPayload;
            const envelope = {
                eventId: `evt_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
                timestampIso: new Date().toISOString(),
                sourceChannel: channel,
                pageUrl: launch ? window.location.href.split('#')[0] : window.location.href,
                ...parsedPayload
            };
            if (route.id === 'productList') {
                handleProductListEnvelope(envelope);
            } else if (!productsOnly) {
                log(`[捕获成功] ${parsedPayload.eventType} | 房间: ${roomId}`);
                enqueueEvent(envelope);
            }
        } catch (error) {
            observation.status = 'parseError';
            log('解析目标接口失败:', route.id, error.message);
        } finally {
            updateHud();
        }
    }

    const requiredProductFields = [
        'pay_amt',
        'product_show_ucnt',
        'product_click_ucnt',
        'product_show_click_ucnt_ratio',
        'product_click_pay_ucnt_ratio',
        'gpm'
    ];

    function completeProductPayload(payload) {
        if (!Array.isArray(payload?.products)) return false;
        if (productsOnly && payload.sort?.field && (payload.sort.field !== 'pay_amt' || payload.sort.order !== 'desc')) {
            return false;
        }
        const selected = new Set(Array.isArray(payload.indexSelected) ? payload.indexSelected : []);
        return requiredProductFields.every(field => selected.has(field));
    }

    function startProductCollectionCycle() {
        const collection = state.productCollection;
        if (collection.active) return false;
        const now = Date.now();
        collection.active = true;
        collection.startedAt = now;
        collection.nextReportAt = now + CONFIG.productReportIntervalMs;
        collection.awaitingInitial = true;
        collection.reportSequence = 0;
        return true;
    }

    function updateProductReportStatus() {
        const collection = state.productCollection;
        if (!collection.active || !collection.configurationReady) return;
        if (collection.awaitingInitial) {
            setProductPresetStatus('ready', '已启动  等待首次商品接口');
            return;
        }
        if (productsOnly) {
            setProductPresetStatus('ready', `实时回传 ${collection.reportSequence} 次`);
            return;
        }
        const minutes = Math.max(0, Math.ceil((collection.nextReportAt - Date.now()) / 60000));
        setProductPresetStatus('ready', `已回传 ${collection.reportSequence} 次  下次自动约 ${minutes} 分钟`);
    }

    function publishProductReport(envelope) {
        const collection = state.productCollection;
        const now = Date.now();
        collection.reportSequence++;
        collection.lastReportedId = envelope.eventId;
        collection.lastReportObservedAt = Date.parse(envelope.timestampIso);
        collection.awaitingInitial = false;
        while (collection.nextReportAt <= now) {
            collection.nextReportAt += CONFIG.productReportIntervalMs;
        }
        enqueueEvent({
            ...envelope,
            eventId: `evt_${now}_${Math.random().toString(36).substring(2, 8)}`,
            timestampIso: new Date(now).toISOString(),
            productDataObservedAtIso: envelope.timestampIso,
            productCollectionStartedAtIso: new Date(collection.startedAt).toISOString(),
            productReportIntervalMinutes: productsOnly ? 0 : CONFIG.productReportIntervalMs / 60000,
            productReportSequence: collection.reportSequence,
            productReportTrigger: 'automatic'
        });
        log(`[商品回传] 第 ${collection.reportSequence} 次 | 房间: ${roomId}`);
        updateProductReportStatus();
    }

    function flushDueProductReport() {
        const collection = state.productCollection;
        const envelope = collection.latestEnvelope;
        if (!collection.active || !collection.configurationReady || !completeProductPayload(envelope)) return false;
        if (collection.lastReportedId === envelope.eventId) return false;
        if (!productsOnly && !collection.awaitingInitial && Date.now() < collection.nextReportAt) return false;
        publishProductReport(envelope);
        return true;
    }

    function handleProductListEnvelope(envelope) {
        if (completeProductPayload(envelope)) {
            state.productCollection.latestEnvelope = envelope;
        }
        flushDueProductReport();
    }

    // =========================================================================
    // 5. 消息队列与本地回传传输层 (GM_xmlhttpRequest)
    // =========================================================================
    let activeBatch = null;
    let retryTimer;

    function retireStream() {
        if (retired) return;
        const closeTab = launch && streamChannel && isActiveLivePage();
        retired = true;
        stopCommands?.();
        clearInterval(heartbeatTimer);
        clearTimeout(retryTimer);
        if (captureScript) delete captureScript.dataset.sentinelCaptureReady;
        state.pendingQueue.length = 0;
        activeBatch = null;
        streamChannel = null;
        updateHud();
        if (closeTab) window.close();
    }

    function canReport() {
        return !launch || (streamChannel && streamChannel.url === localCommandUrl('/api/sentinel/commands/poll'));
    }

    function onStream(accepted, channel) {
        if (accepted === false) {
            retireStream();
            return false;
        }
        if (!launch) return true;
        streamChannel = accepted === true ? channel : null;
        if (!streamChannel) return false;
        flushPendingEvents();
        return !retired;
    }

    function enqueueEvent(event) {
        if (retired) return;
        state.capturedCount++;
        state.pendingQueue.push(event);

        if (state.pendingQueue.length + (activeBatch?.length || 0) > CONFIG.maxQueueSize) {
            state.pendingQueue.shift();
        }
        flushPendingEvents();
    }

    function sendToBackend(endpoint, data, onSuccess, onError) {
        if (typeof GM_xmlhttpRequest !== 'function') {
            onError(new Error('GM_xmlhttpRequest 不可用'));
            return;
        }

        let settled = false;
        function finish(callback, value) {
            if (settled || retired) return;
            settled = true;
            callback(value);
        }

        try {
            const stream = streamChannel && { clientId: streamChannel.clientId, clientKey: streamChannel.clientKey };
            GM_xmlhttpRequest({
                method: 'POST',
                url: stream ? new URL(endpoint, streamChannel.url).href : `${CONFIG.backendUrl}${endpoint}`,
                ...(stream && { anonymous: true, redirect: 'error' }),
                headers: {
                    'Content-Type': 'application/json'
                },
                data: JSON.stringify(stream ? { ...data, stream } : data),
                timeout: 4000,
                onload: (response) => {
                    if (settled || retired) return;
                    let body;
                    try { body = JSON.parse(response.responseText); } catch {}
                    if (body?.streamAccepted === false) return retireStream();
                    if (response.status >= 200 && response.status < 300) {
                        finish(onSuccess, body);
                    } else {
                        finish(onError, new Error(`Server error: HTTP ${response.status}`));
                    }
                },
                onerror: error => finish(onError, error),
                ontimeout: () => finish(onError, new Error('Request timed out')),
                onabort: () => finish(onError, new Error('Request aborted'))
            });
        } catch (error) {
            finish(onError, error);
        }
    }

    function flushPendingEvents() {
        if (!isActiveLivePage() || !canReport() || activeBatch || state.pendingQueue.length === 0) return;
        activeBatch = state.pendingQueue.splice(0, CONFIG.maxBatchSize);
        sendActiveBatch();
    }

    function isFreshLiveEvent(event) {
        return Date.parse(event.productDataObservedAtIso || event.timestampIso) >= state.liveDataSince;
    }

    function applyLiveDataCutoff(since) {
        if (!Number.isFinite(since) || since <= state.liveDataSince) return;
        state.liveDataSince = since;
        state.pendingQueue = state.pendingQueue.filter(isFreshLiveEvent);
        for (const [route, observation] of state.latestResponses) {
            if (observation.observedAt < since) state.latestResponses.delete(route);
        }
        const collection = state.productCollection;
        if (collection.latestEnvelope && !isFreshLiveEvent(collection.latestEnvelope)) {
            collection.latestEnvelope = null;
        }
        if (collection.active && collection.lastReportObservedAt < since) {
            collection.awaitingInitial = true;
            flushDueProductReport();
            updateProductReportStatus();
        }
    }

    function sendActiveBatch() {
        if (retired || !activeBatch) return;
        const batch = activeBatch.filter(isFreshLiveEvent);
        if (!batch.length) {
            activeBatch = null;
            flushPendingEvents();
            return;
        }
        activeBatch = batch;
        if (!isActiveLivePage() || !canReport()) {
            state.pendingQueue.unshift(...batch);
            activeBatch = null;
            return;
        }

        sendToBackend(
            '/api/stream/events',
            { events: batch },
            () => {
                activeBatch = null;
                state.sentCount += batch.length;
                state.connected = true;
                updateHud();
                flushPendingEvents();
            },
            (error) => {
                state.connected = false;
                updateHud();
                log('回传本地总控失败:', error?.message || '请求失败');
                // 保留整批事件和原有事件 ID，避免重试时丢数据或改变顺序。
                retryTimer = setTimeout(sendActiveBatch, CONFIG.retryDelayMs);
            }
        );
    }

    function sendHeartbeat() {
        if (!isActiveLivePage()) {
            updateHud();
            return;
        }
        if (state.heartbeatInFlight || !canReport()) return;

        state.heartbeatInFlight = true;
        sendToBackend(
            '/api/sentinel/heartbeat',
            {
                sentinelVersion: CONFIG.version,
                roomId,
                shopName: state.shopName || '',
                capturedCount: state.capturedCount,
                sentCount: state.sentCount,
                timestampIso: new Date().toISOString()
            },
            (response) => {
                state.heartbeatInFlight = false;
                state.connected = true;
                state.lastHeartbeatTs = Date.now();
                applyLiveDataCutoff(Date.parse(response?.liveDataSinceIso));
                updateHud();
            },
            () => {
                state.heartbeatInFlight = false;
                state.connected = false;
                updateHud();
            }
        );
    }

    const heartbeatTimer = setInterval(sendHeartbeat, CONFIG.heartbeatIntervalMs);

    // =========================================================================
    // 6. 页面网络响应监听
    // =========================================================================

    function installNetworkHooks(pageWindow, paths, canCapture, notify) {
        const xhrPrototype = pageWindow.XMLHttpRequest.prototype;
        const { open, send } = xhrPrototype;
        const eventPrototype = pageWindow.EventTarget?.prototype || xhrPrototype;
        const { addEventListener, removeEventListener } = eventPrototype;
        const observers = new WeakMap();

        function targetUrl(value) {
            if (!value) return '';
            try {
                const url = new URL(value, pageWindow.location.href);
                const path = url.pathname.replace(/\/$/, '');
                if (path.includes('/compass_api/') && paths.some(endpoint => path.endsWith(endpoint))) {
                    return url.href;
                }
            } catch {
                // 无法识别的地址交给页面原有网络代码。
            }
            return '';
        }

        function observeXhr(xhr, requestedUrl) {
            let handled = false;
            const listeners = [
                ['readystatechange', onReadyState],
                ['load', captureResponse],
                ['loadend', captureResponse]
            ];

            function cleanup() {
                if (handled) return;
                handled = true;
                observers.delete(xhr);
                for (const [type, listener] of listeners) {
                    try {
                        removeEventListener.call(xhr, type, listener, true);
                    } catch {
                        try {
                            xhr.removeEventListener(type, listener, true);
                        } catch {
                            // 清理监听器失败时仍保留页面原有的请求行为。
                        }
                    }
                }
            }

            function onReadyState() {
                // 在页面回调可能取消或复用请求前读取已完成的响应。
                if (xhr.readyState === 4) captureResponse();
            }

            function captureResponse() {
                if (handled) return;
                cleanup();
                if (!canCapture()) return;

                const url = targetUrl(xhr.responseURL) || requestedUrl;
                if (!url || xhr.status === 0) return;

                let text;
                try {
                    text = xhr.responseType === 'json' ? JSON.stringify(xhr.response) : xhr.responseText;
                } catch {
                    notify(url, '', 'xhr', true);
                    return;
                }
                notify(url, text, 'xhr');
            }

            observers.set(xhr, cleanup);
            try {
                for (const [type, listener] of listeners) {
                    try {
                        addEventListener.call(xhr, type, listener, true);
                    } catch {
                        xhr.addEventListener(type, listener, true);
                    }
                }
            } catch {
                cleanup();
            }
        }

        xhrPrototype.open = function (method, url, ...args) {
            const result = open.apply(this, [method, url, ...args]);
            observers.get(this)?.();
            // 在页面注册后续回调前开始监听，防止响应被同步清空。
            if (canCapture()) observeXhr(this, targetUrl(url));
            return result;
        };

        xhrPrototype.send = function (...args) {
            if (canCapture() && !observers.has(this)) observeXhr(this, '');
            try {
                return send.apply(this, args);
            } catch (error) {
                observers.get(this)?.();
                throw error;
            }
        };

        const originalFetch = pageWindow.fetch;
        if (typeof originalFetch === 'function') {
            pageWindow.fetch = async function (...args) {
                const capture = canCapture();
                const response = await originalFetch.apply(this, args);
                if (!capture || !canCapture()) return response;
                const input = args[0];
                const url = targetUrl(response.url) || targetUrl(input?.url || input);
                if (!url) return response;

                try {
                    response.clone().text().then(
                        text => notify(url, text, 'fetch'),
                        () => notify(url, '', 'fetch', true)
                    );
                } catch {
                    notify(url, '', 'fetch', true);
                }
                return response;
            };
        }
    }

    const capturePaths = captureRoutes.map(route => route.path);
    const captureSource = `DOUYIN_SENTINEL_RAW_${Math.random().toString(36).slice(2)}`;

    window.addEventListener('message', (event) => {
        if (event.origin !== window.location.origin || event.data?.source !== captureSource) return;
        const { url, text, channel, readError } = event.data;
        processApiResponse(url, text, channel, readError);
    }, true);

    let captureScript;
    function injectMainWorldHook() {
        const parent = document.head || document.documentElement;
        if (!parent) return false;

        const script = document.createElement('script');
        script.textContent = `(() => {
            const script = document.currentScript;
            const post = window.postMessage.bind(window);
            const origin = window.location.origin;
            const getLivePageRoomId = ${getLivePageRoomId.toString()};
            const canCapture = () => script.dataset.sentinelCaptureReady === 'true'
                && getLivePageRoomId(window.location.href) === ${JSON.stringify(roomId)};
            (${installNetworkHooks.toString()})(window, ${JSON.stringify(capturePaths)}, canCapture, (url, text, channel, readError) => {
                post({ source: ${JSON.stringify(captureSource)}, url, text, channel, readError }, origin);
            });
            script.dataset.sentinelCaptureReady = 'true';
        })();`;

        try {
            parent.appendChild(script);
            if (script.dataset.sentinelCaptureReady !== 'true') return false;
            captureScript = script;
            return true;
        } finally {
            script.remove();
        }
    }

    function startNetworkCapture() {
        try {
            if (injectMainWorldHook()) {
                log('主页面网络监听已就绪');
                return;
            }
        } catch (error) {
            log('主页面网络监听未能安装:', error.message);
        }

        try {
            installNetworkHooks(browserWindow, capturePaths, isActiveLivePage, processApiResponse);
            log('备用网络监听已就绪');
        } catch (error) {
            log('备用网络监听未能安装:', error.message);
        }
    }

    startNetworkCapture();

    // =========================================================================
    // 7. 使用罗盘原生配置应用八项指标
    // =========================================================================
    const compassPreset = [
        { label: '千次观看用户支付金额', field: 'gpm_amount_yuan', indexName: 'gpm' },
        { label: '观看-成交率(人数)', field: 'watch_pay_ucnt_ratio', indexName: 'watch_pay_ucnt_ratio' },
        { label: '人均观看时长', field: 'avg_watch_duration_seconds', indexName: 'avg_watch_duration' },
        { label: '投放消耗(店铺绑定)', field: 'ad_cost_yuan', indexName: 'stat_cost' },
        { label: '成交老粉占比', field: 'old_fans_pay_ucnt_ratio', indexName: 'old_fans_pay_ucnt_ratio' },
        { label: '观看-互动率(人数)', field: 'interact_watch_ucnt_ratio', indexName: 'interact_watch_ucnt_ratio' },
        { label: '观看-关注率(人数)', field: 'follow_anchor_watch_ucnt_ratio', indexName: 'follow_anchor_watch_ucnt_ratio' },
        { label: '退款金额占比', field: 'real_refund_amt_ratio', indexName: 'real_refund_amt_ratio' }
    ];
    const minMetricCount = 6;
    const maxMetricCount = 12;
    const presetLabels = new Set(compassPreset.map(metric => metric.label));
    let presetState = 'idle';
    let presetMessage = '等待开始';
    let presetError, presetErrorTimer;

    function showPresetError(message) {
        presetError = message;
        clearTimeout(presetErrorTimer);
        presetErrorTimer = setTimeout(() => {
            presetError = '';
            updateHud();
        }, 5000);
    }

    function setPresetStatus(status, message) {
        presetState = status;
        presetMessage = message;
        if (status === 'error') showPresetError(message);
        updateHud();
    }

    function findMetricDialog() {
        return [...document.querySelectorAll('[class*="checkboxModalWrap"]')]
            .find(dialog => dialog.getClientRects().length > 0);
    }

    function readMetricOptions(dialog) {
        return [...dialog.querySelectorAll('input[type="checkbox"]')]
            .map(input => ({ input, label: input.closest('label')?.textContent.trim() }));
    }

    function findDialogButton(dialog, label) {
        return [...dialog.querySelectorAll('button')].find(button => button.textContent.trim() === label);
    }

    function invalidMetricCount(count) {
        return count < minMetricCount || count > maxMetricCount;
    }

    function hasExactIndexSelection(payload, requiredFields) {
        const selected = Array.isArray(payload?.indexSelected) ? payload.indexSelected.map(String) : [];
        const required = new Set(requiredFields);
        return selected.length === required.size && selected.every(field => required.has(field));
    }

    function hasCurrentCompassPreset() {
        const latest = state.latestResponses.get('coreData');
        return latest?.status === 'parsed' && hasExactIndexSelection(
            latest.payload,
            compassPreset.map(metric => metric.indexName)
        );
    }

    function metricDialogProblem() {
        const dialog = findMetricDialog();
        if (!dialog) return '罗盘指标配置未打开';
        const options = readMetricOptions(dialog);
        if (!options.length) return '罗盘指标选项未加载';
        if (compassPreset.some(metric => !options.some(item => item.label === metric.label))) {
            return '当前罗盘缺少预设指标';
        }
        if (invalidMetricCount(options.filter(item => item.input.checked).length)) {
            return '罗盘选中项须保持在 6 至 12 项';
        }
        return '';
    }

    async function waitForPreset(check, timeoutMs, message) {
        const stepMs = 80;
        for (let elapsed = 0; elapsed <= timeoutMs; elapsed += stepMs) {
            if (!isActiveLivePage()) throw new Error('房间已切换');
            const result = check();
            if (result) return result;
            await new Promise(resolve => setTimeout(resolve, stepMs));
        }
        throw new Error(typeof message === 'function' ? message() : message);
    }

    async function applyCompassPreset() {
        if (!isActiveLivePage() || presetState === 'configuring' || presetState === 'waiting') return;
        if (hasCurrentCompassPreset()) {
            setPresetStatus('ready', '已检测到八项指标  无需重新配置');
            if (typeof showHudMessage === 'function') showHudMessage('success', '已配置');
            return;
        }
        setPresetStatus('configuring', '正在选择罗盘指标');

        let ownsOpenDialog = false;
        try {
            if (!findMetricDialog()) {
                const gear = await waitForPreset(
                    () => document.querySelector('[class*="topBtn--"] > [class*="config--"]'),
                    2400, '找不到罗盘核心指标设置'
                );
                if (!findMetricDialog()) {
                    ownsOpenDialog = true;
                    gear.click();
                }
            }

            // 罗盘可能先渲染弹窗，再异步填入复选框及当前勾选状态。
            setPresetStatus('configuring', '等待罗盘加载指标选项');
            await waitForPreset(() => !metricDialogProblem(), 4800, metricDialogProblem);

            const currentOptions = () => {
                const dialog = findMetricDialog();
                return dialog ? readMetricOptions(dialog) : [];
            };
            const option = label => currentOptions().find(item => item.label === label)?.input;
            const selectedOptions = () => currentOptions().filter(item => item.input.checked);
            const checkSelectedCount = (selected) => {
                if (invalidMetricCount(selected.length)) {
                    throw new Error('罗盘选中项须保持在 6 至 12 项');
                }
            };
            const missing = compassPreset.filter(metric => !option(metric.label)?.checked);
            let selectionChanged = false;
            setPresetStatus('configuring', '正在选择罗盘指标');

            for (const { label } of missing) {
                if (!isActiveLivePage()) throw new Error('房间已切换');
                const selected = selectedOptions();
                checkSelectedCount(selected);
                const target = option(label);
                if (!target) throw new Error('罗盘指标选项已变化，请重试');
                if (target.checked) continue;
                if (target.disabled || selected.length === maxMetricCount) {
                    if (selected.length === minMetricCount) throw new Error('当前仅选中 6 项，所需指标暂不可选');
                    const replaceable = selected
                        .filter(item => !item.input.disabled && item.label && !presetLabels.has(item.label));
                    const removed = replaceable[0];
                    if (!removed) throw new Error('罗盘没有可替换的指标位置');
                    removed.input.click();
                    selectionChanged = true;
                    await waitForPreset(() => option(removed.label)?.checked === false && option(label)?.disabled === false,
                        1200, '罗盘未释放指标位置');
                }
                const enabledTarget = option(label);
                if (!enabledTarget || enabledTarget.disabled) throw new Error('罗盘指标暂不可选');
                enabledTarget.click();
                selectionChanged = true;
                await waitForPreset(() => option(label)?.checked, 1200, '罗盘未勾选指标');
            }

            // 项目只消费这八项。补齐目标项后清掉所有其他项，避免“包含八项”被误判成“仅有八项”。
            for (const extra of selectedOptions().filter(item => item.label && !presetLabels.has(item.label))) {
                const current = option(extra.label);
                if (!current || current.disabled) throw new Error('罗盘多余指标暂不可取消');
                current.click();
                selectionChanged = true;
                await waitForPreset(() => option(extra.label)?.checked === false, 1200, '罗盘未取消多余指标');
            }

            if (!isActiveLivePage()) throw new Error('房间已切换');
            const finalSelection = selectedOptions();
            if (finalSelection.length !== compassPreset.length ||
                compassPreset.some(metric => !option(metric.label)?.checked) ||
                finalSelection.some(item => !presetLabels.has(item.label))) {
                throw new Error('罗盘指标未严格配置为目标八项');
            }
            const dialog = findMetricDialog();
            const action = dialog && findDialogButton(dialog, selectionChanged || !ownsOpenDialog ? '确认' : '取消');
            if (!action || action.disabled) throw new Error('罗盘指标配置暂时无法提交');

            const previousResponse = state.latestResponses.get('coreData');
            setPresetStatus('waiting', '已选定八项，等待罗盘返回');
            action.click();
            await waitForPreset(() => !findMetricDialog(), 2400, '罗盘指标配置未关闭');
            ownsOpenDialog = false;

            await waitForPreset(() => {
                const response = state.latestResponses.get('coreData');
                return response && response !== previousResponse && response.status === 'parsed' &&
                    compassPreset.every(metric => Number.isFinite(response.payload?.[metric.field]));
            }, 16000, '等待八项指标超时，可重新配置');
            setPresetStatus('ready', '八项指标配置完成');
        } catch (error) {
            if (ownsOpenDialog && isActiveLivePage()) {
                const dialog = findMetricDialog();
                if (dialog) findDialogButton(dialog, '取消')?.click();
            }
            setPresetStatus('error', sanitizeText(error.message) || '罗盘指标配置失败');
        }
    }

    const productPreset = [
        { label: '累计用户支付金额', field: 'pay_amt' },
        { label: '商品曝光人数', field: 'product_show_ucnt' },
        { label: '商品点击人数', field: 'product_click_ucnt' },
        { label: '曝光-点击转化率', field: 'product_show_click_ucnt_ratio' },
        { label: '点击-成交转化率', field: 'product_click_pay_ucnt_ratio' },
        { label: '商品千次曝光成交', field: 'gpm' }
    ];
    const productPresetLabels = new Set(productPreset.map(metric => metric.label));
    let productPresetState = 'idle';
    let productPresetMessage = '等待配置';

    function setProductPresetStatus(status, message) {
        productPresetState = status;
        productPresetMessage = message;
        if (status === 'error') showPresetError(message);
        updateHud();
    }

    function visibleElementByText(selector, label) {
        return [...document.querySelectorAll(selector)].find(element =>
            element.getClientRects().length > 0 && element.textContent.trim() === label
        );
    }

    function findProductTab() {
        return [...document.querySelectorAll('a[href="#product"], a[href$="#product"], [role="tab"]')]
            .find(element => element.getAttribute('href')?.endsWith('#product') || element.textContent.includes('商品'));
    }

    function findProductPaymentHeader() {
        return visibleElementByText('th, [role="columnheader"]', '累计用户支付金额');
    }

    function hasCurrentProductPreset() {
        const envelope = state.productCollection.latestEnvelope;
        return hasExactIndexSelection(envelope, productPreset.map(metric => metric.field)) &&
            envelope?.sort?.field === 'pay_amt' && envelope?.sort?.order === 'desc';
    }

    async function applyProductPreset() {
        if (!isActiveLivePage() || productPresetState === 'configuring') return;
        startProductCollectionCycle();
        if (hasCurrentProductPreset()) {
            state.productCollection.configurationReady = true;
            setProductPresetStatus('ready', '已检测到六项指标  支付金额倒序');
            if (typeof showHudMessage === 'function') showHudMessage('success', '已配置');
            flushDueProductReport();
            updateProductReportStatus();
            return;
        }
        state.productCollection.configurationReady = false;
        setProductPresetStatus('configuring', '正在打开商品列表');

        let ownsOpenDialog = false;
        try {
            const productTab = findProductTab();
            if (!productTab) throw new Error('找不到罗盘商品列表');
            const tabActive = window.location.hash === '#product' || productTab.getAttribute('aria-selected') === 'true';
            if (!tabActive) productTab.click();

            const configButton = await waitForPreset(
                () => visibleElementByText('button', '配置列表'),
                4000, '找不到商品配置列表按钮'
            );
            if (!findMetricDialog()) {
                ownsOpenDialog = true;
                configButton.click();
            }

            setProductPresetStatus('configuring', '等待商品指标选项');
            await waitForPreset(() => {
                const dialog = findMetricDialog();
                const options = dialog ? readMetricOptions(dialog) : [];
                return options.length > 0 && productPreset.every(metric =>
                    options.some(item => item.label === metric.label)
                );
            }, 4800, '当前商品列表缺少所需指标');

            const currentOptions = () => {
                const dialog = findMetricDialog();
                return dialog ? readMetricOptions(dialog) : [];
            };
            const option = label => currentOptions().find(item => item.label === label)?.input;
            const selectedOptions = () => currentOptions().filter(item => item.input.checked);
            let selectionChanged = false;
            setProductPresetStatus('configuring', '正在选择六项商品指标');

            for (const { label } of productPreset) {
                if (option(label)?.checked) continue;
                const selected = selectedOptions();
                if (selected.length >= productPreset.length || option(label)?.disabled) {
                    const removable = selected.find(item =>
                        item.label && !productPresetLabels.has(item.label) && !item.input.disabled
                    );
                    if (!removable) throw new Error('商品列表没有可替换的指标位置');
                    removable.input.click();
                    selectionChanged = true;
                    await waitForPreset(() => option(removable.label)?.checked === false && option(label)?.disabled === false,
                        1200, '商品列表未释放指标位置');
                }
                const target = option(label);
                if (!target || target.disabled) throw new Error('商品指标暂不可选');
                target.click();
                selectionChanged = true;
                await waitForPreset(() => option(label)?.checked, 1200, '商品指标未勾选');
            }

            for (const extra of selectedOptions().filter(item => item.label && !productPresetLabels.has(item.label))) {
                const current = option(extra.label);
                if (!current || current.disabled) throw new Error('商品多余指标暂不可取消');
                current.click();
                selectionChanged = true;
                await waitForPreset(() => option(extra.label)?.checked === false, 1200, '商品多余指标未取消');
            }

            const finalSelection = selectedOptions();
            if (finalSelection.length !== productPreset.length ||
                productPreset.some(metric => !option(metric.label)?.checked) ||
                finalSelection.some(item => !productPresetLabels.has(item.label))) {
                throw new Error('商品指标未严格配置为目标六项');
            }

            const dialog = findMetricDialog();
            const action = dialog && findDialogButton(dialog, selectionChanged || !ownsOpenDialog ? '确认' : '取消');
            if (!action || action.disabled) throw new Error('商品指标配置暂时无法提交');
            action.click();
            await waitForPreset(() => !findMetricDialog(), 2400, '商品指标配置未关闭');
            ownsOpenDialog = false;

            setProductPresetStatus('configuring', '正在设置支付金额倒序');
            await waitForPreset(findProductPaymentHeader, 4000, '找不到累计用户支付金额表头');
            for (let attempt = 0; attempt < 3; attempt++) {
                const header = findProductPaymentHeader();
                if (!header) throw new Error('累计用户支付金额表头已变化');
                const direction = header.getAttribute('aria-sort');
                if (direction === 'descending') break;
                header.click();
                await waitForPreset(() => {
                    const current = findProductPaymentHeader();
                    return current && current.getAttribute('aria-sort') !== direction;
                }, 1600, '商品列表排序状态未更新');
            }
            if (findProductPaymentHeader()?.getAttribute('aria-sort') !== 'descending') {
                throw new Error('累计用户支付金额未设置为倒序');
            }
            state.productCollection.configurationReady = true;
            setProductPresetStatus('ready', '六项商品指标  支付金额倒序');
            flushDueProductReport();
            updateProductReportStatus();
        } catch (error) {
            state.productCollection.configurationReady = false;
            if (ownsOpenDialog && isActiveLivePage()) {
                const dialog = findMetricDialog();
                if (dialog) findDialogButton(dialog, '取消')?.click();
            }
            setProductPresetStatus('error', sanitizeText(error.message) || '商品指标配置失败');
        }
    }

    // =========================================================================
    // 8. 罗盘控制面板
    // =========================================================================
    const captureStatus = {
        parsed: '已解析',
        empty: '无可用数据',
        apiError: '接口返回错误',
        readError: '响应读取失败',
        invalidJson: '响应不是有效 JSON',
        parseError: '解析失败'
    };
    const panelMoney = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
    const panelTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    let hud = null;
    let elementPlusStylesInstalled = false;
    let fallbackToastTimer = null;
    let uiFrameworkLoadAttempted = false;
    let vueRuntime = null;
    let elementPlusRuntime = null;

    function loadUiFrameworks() {
        if (globalThis.Vue && globalThis.ElementPlus) {
            vueRuntime = globalThis.Vue;
            elementPlusRuntime = globalThis.ElementPlus;
            return true;
        }
        if (uiFrameworkLoadAttempted || typeof GM_getResourceText !== 'function') return false;
        uiFrameworkLoadAttempted = true;

        try {
            const vueSource = GM_getResourceText('vueRuntimeJs');
            const elementPlusSource = GM_getResourceText('elementPlusJs');
            if (!vueSource || !elementPlusSource) throw new Error('框架资源未加载');

            // Tampermonkey 在部分 Edge 环境中会隔离多个 @require 的全局变量。
            // 将两个固定版本资源放进同一个沙箱全局执行，确保 Element Plus 能读取 globalThis.Vue。
            (0, eval)(`${vueSource}\n;globalThis.Vue = Vue;\n${elementPlusSource}\n//# sourceURL=douyin-sentinel-ui-frameworks.js`);
        } catch (error) {
            log('Vue 面板依赖加载失败，使用原生面板:', error?.message || error);
            return false;
        }

        vueRuntime = globalThis.Vue || null;
        elementPlusRuntime = globalThis.ElementPlus || null;
        return Boolean(vueRuntime && elementPlusRuntime);
    }

    function showHudMessage(type, message) {
        const safeMessage = sanitizeText(String(message || ''));
        if (!safeMessage) return;
        const messageApi = elementPlusRuntime?.ElMessage || globalThis.ElementPlus?.ElMessage;
        if (typeof messageApi === 'function') {
            messageApi({ type, message: safeMessage, duration: 1800, showClose: false });
            return;
        }
        if (!hud?.root) return;
        let toast = hud.root.querySelector('#douyin-sentinel-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'douyin-sentinel-toast';
            if (toast.style) Object.assign(toast.style, {
                position: 'absolute',
                right: '12px',
                bottom: '54px',
                zIndex: '5',
                padding: '8px 16px',
                border: '1px solid rgba(255, 255, 255, 0.16)',
                borderRadius: '9999px',
                background: 'linear-gradient(180deg, rgba(28, 30, 38, 0.88) 0%, rgba(14, 15, 20, 0.96) 100%)',
                backdropFilter: 'blur(18px) saturate(180%)',
                webkitBackdropFilter: 'blur(18px) saturate(180%)',
                color: '#30d158',
                boxShadow: '0 14px 34px rgba(0, 0, 0, 0.55), inset 0 1px 1px rgba(255, 255, 255, 0.28)',
                fontSize: '12px',
                fontWeight: '600'
            });
            hud.root.appendChild(toast);
        }
        toast.textContent = safeMessage;
        toast.hidden = false;
        if (fallbackToastTimer) clearTimeout(fallbackToastTimer);
        fallbackToastTimer = setTimeout(() => { toast.hidden = true; }, 1800);
    }

    function createHud() {
        if (hud || !document.body || !isActiveLivePage()) return;
        if (loadUiFrameworks()) {
            try {
                createVueHud();
                return;
            } catch (error) {
                log('Vue 面板挂载失败，使用原生面板:', error?.message || error);
                try { hud?.app?.unmount?.(); } catch {}
                hud?.host?.remove?.();
                hud = null;
            }
        }
        createLegacyHud();
    }

    const collectionPanelStyle = `
        :host([data-collecting="true"]) #douyin-sentinel-panel {
            position: fixed; top: 102px; left: min(666px, 100% - 1083px); width: 416px;
        }
        @media (max-width: 1095px) {
            :host([data-collecting="true"]) #douyin-sentinel-panel {
                left: auto; right: 12px; width: min(360px, 100% - 24px);
            }
        }
    `;

    function createVueHud() {
        const Vue = vueRuntime;
        const ElementPlus = elementPlusRuntime;
        if (!Vue || !ElementPlus) throw new Error('Vue 面板运行时不可用');
        const host = document.createElement('div');
        host.id = 'douyin-sentinel-hud';
        const root = host.attachShadow({ mode: 'open' });
        const elementPlusCss = typeof GM_getResourceText === 'function' ?
            GM_getResourceText('elementPlusCss') : '';
        if (elementPlusCss) {
            const libraryStyle = document.createElement('style');
            libraryStyle.textContent = elementPlusCss;
            root.appendChild(libraryStyle);
            if (!elementPlusStylesInstalled && typeof GM_addStyle === 'function') {
                GM_addStyle(`${elementPlusCss}\n.el-message{background:linear-gradient(180deg, rgba(28,30,38,0.9), rgba(14,15,20,0.96))!important;border:1px solid rgba(255,255,255,0.16)!important;border-radius:999px!important;backdrop-filter:blur(18px) saturate(180%)!important;-webkit-backdrop-filter:blur(18px) saturate(180%)!important;color:#f5f5f7!important;box-shadow:0 14px 34px rgba(0,0,0,0.55),inset 0 1px 1px rgba(255,255,255,0.28)!important}.el-message__content{color:inherit!important}`);
                elementPlusStylesInstalled = true;
            }
        }
        const style = document.createElement('style');
        style.textContent = `
            :host {
                position: fixed;
                left: max(12px, min(666px, calc(100vw - 428px)));
                top: 50px;
                z-index: 2147483647;
                width: min(416px, calc(100vw - 24px));
                font: 13px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif;
                color: #f5f5f7;
                color-scheme: dark;
                --el-color-primary: #30d158;
                --el-color-primary-light-3: #52dc74;
                --el-color-primary-light-5: #77e592;
                --el-color-primary-dark-2: #24a946;
                --el-bg-color: rgba(18, 20, 26, 0.85);
                --el-bg-color-overlay: rgba(26, 28, 36, 0.92);
                --el-fill-color-blank: rgba(18, 20, 26, 0.72);
                --el-fill-color-light: rgba(255, 255, 255, 0.05);
                --el-border-color: rgba(255, 255, 255, 0.14);
                --el-border-color-light: rgba(255, 255, 255, 0.08);
                --el-text-color-primary: #f5f5f7;
                --el-text-color-regular: #d1d1d6;
                --el-text-color-secondary: #8e8e93;
                --mint: #30d158;
                --mint-glow: rgba(48, 209, 88, 0.32);
                --amber: #ff9f0a;
                --muted: #8e8e93;
                --line: rgba(255, 255, 255, 0.08);
                --mono: ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace;
                --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
                --ease-spring: cubic-bezier(0.22, 1, 0.36, 1);
            }
            *, *::before, *::after { box-sizing: border-box; }
            :host([hidden]), [hidden] { display: none !important; }
            .sentinel-frame { width: 100%; }
            ${collectionPanelStyle}
            .sentinel-card {
                max-height: min(620px, calc(100dvh - 115px));
                overflow: hidden;
                border: 1px solid rgba(255, 255, 255, 0.15);
                border-radius: 20px;
                background: linear-gradient(180deg, rgba(24, 26, 32, 0.82) 0%, rgba(12, 13, 17, 0.92) 100%);
                backdrop-filter: blur(28px) saturate(185%);
                -webkit-backdrop-filter: blur(28px) saturate(185%);
                box-shadow: 0 28px 64px rgba(0, 0, 0, 0.65),
                            inset 0 1px 1px 0 rgba(255, 255, 255, 0.34),
                            inset 0 -1px 2px 0 rgba(0, 0, 0, 0.45);
                transform-origin: top left;
                transition: transform 0.34s var(--ease-spring), opacity 0.22s var(--ease-out);
            }
            @starting-style {
                .sentinel-card {
                    opacity: 0;
                    transform: translateY(-10px) scale(0.92);
                }
            }
            .sentinel-card > .el-card__body { padding: 0; }
            .panel-head { padding: 16px 18px 14px; border-bottom: 1px solid var(--line); }
            .head-line { display: flex; align-items: center; gap: 8px; }
            h2 { margin: 0 auto 0 0; font-size: 16px; font-weight: 600; line-height: 1.3; letter-spacing: -0.015em; color: #f5f5f7; }
            .room { margin: 6px 0 0; color: var(--muted); overflow-wrap: anywhere; font-size: 12px; letter-spacing: 0.01em; }
            .connection.el-tag {
                --el-tag-bg-color: rgba(255, 159, 10, 0.12);
                --el-tag-border-color: rgba(255, 159, 10, 0.32);
                --el-tag-text-color: var(--amber);
                border-radius: 9999px;
                letter-spacing: 0.015em;
            }
            .connection.connected.el-tag {
                --el-tag-text-color: var(--mint);
                --el-tag-border-color: rgba(48, 209, 88, 0.38);
                --el-tag-bg-color: rgba(48, 209, 88, 0.14);
            }
            .settings.el-button {
                padding-inline: 10px;
                color: #d1d1d6;
                border-radius: 9999px;
                background: rgba(255, 255, 255, 0.06);
                border: 1px solid rgba(255, 255, 255, 0.12);
                transition: transform 100ms var(--ease-out), background-color 0.16s ease, color 0.16s ease;
            }
            .settings.el-button:active { transform: scale(0.95); }
            @media (hover: hover) and (pointer: fine) {
                .settings.el-button:hover { background: rgba(255, 255, 255, 0.12); color: #ffffff; }
            }
            .preset {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding: 12px 18px;
                border-bottom: 1px solid var(--line);
                background: rgba(255, 255, 255, 0.02);
            }
            .preset strong { display: block; font-size: 13px; font-weight: 600; color: #f5f5f7; }
            .preset-status { display: block; margin-top: 2px; color: var(--muted); font-size: 11px; letter-spacing: 0.015em; }
            .preset-status[data-state="ready"] { color: var(--mint); }
            .preset-status[data-state="error"] { color: var(--amber); }
            .start.el-button {
                min-width: 88px;
                font-weight: 600;
                border-radius: 9999px;
                background: var(--mint);
                border: none;
                color: #06180b;
                transition: transform 100ms var(--ease-out), background-color 0.16s ease, box-shadow 0.16s ease;
            }
            .start.el-button:active:not(:disabled) { transform: scale(0.95); }
            @media (hover: hover) and (pointer: fine) {
                .start.el-button:hover:not(:disabled) {
                    background: #42df6a;
                    box-shadow: 0 4px 14px var(--mint-glow);
                }
            }
            .counters {
                display: grid;
                grid-template-columns: repeat(3, 1fr);
                border-bottom: 1px solid var(--line);
                background: rgba(0, 0, 0, 0.28);
            }
            .counter { padding: 10px 12px 11px 18px; }
            .counter + .counter { border-left: 1px solid var(--line); }
            .counter-label { color: var(--muted); font-size: 11px; letter-spacing: 0.02em; }
            .counter-value { margin-top: 2px; font: 600 21px/1.2 var(--mono); font-variant-numeric: tabular-nums; color: #f5f5f7; }
            .counter:first-child .counter-value { color: var(--mint); }
            .body { min-height: 0; padding: 12px 18px 16px; }
            .body h3 { margin: 0 0 8px; color: var(--muted); font-size: 11px; font-weight: 600; letter-spacing: 0.02em; }
            .empty {
                margin: 0;
                padding: 16px 14px;
                color: var(--muted);
                border: 1px dashed rgba(255, 255, 255, 0.16);
                border-radius: 12px;
                background: rgba(255, 255, 255, 0.025);
                font-size: 12px;
                text-align: center;
            }
            .event { border-bottom: 1px solid var(--line); }
            .event:last-child { border-bottom: none; }
            .event > summary { cursor: pointer; list-style: none; padding: 9px 0; transition: transform 100ms var(--ease-out); }
            .event > summary:active { transform: scale(0.99); }
            .event > summary::-webkit-details-marker { display: none; }
            .row-line { display: flex; align-items: center; gap: 8px; }
            .row-line > strong { margin-right: auto; font-size: 12px; color: #f5f5f7; }
            .row-line::after { content: "+"; width: 12px; text-align: center; color: var(--muted); }
            .event[open] .row-line::after { content: "−"; }
            .meta { color: var(--muted); font: 11px/1.5 var(--mono); font-variant-numeric: tabular-nums; }
            .status { color: var(--amber); font-size: 11px; letter-spacing: 0.015em; }
            .event[data-status="parsed"] .status { color: var(--mint); }
            .data-summary { display: block; color: #d1d1d6; font-size: 12px; margin-top: 3px; overflow-wrap: anywhere; }
            .raw { margin: 0 0 11px; color: var(--muted); font-size: 11px; }
            .raw > summary { cursor: pointer; }
            pre {
                max-height: 225px;
                overflow: auto;
                padding: 10px;
                margin: 4px 0 8px;
                border: 1px solid var(--line);
                border-radius: 10px;
                background: rgba(0, 0, 0, 0.45);
                color: #d1d1d6;
                font: 11px/1.55 var(--mono);
                white-space: pre-wrap;
                overflow-wrap: anywhere;
                user-select: text;
            }
            .toggle-row { display: flex; justify-content: flex-start; margin-bottom: 10px; }
            #douyin-sentinel-toggle.el-button {
                height: 40px;
                padding-inline: 18px;
                border-radius: 9999px;
                border: 1px solid rgba(255, 255, 255, 0.18);
                background: linear-gradient(180deg, rgba(28, 30, 38, 0.86) 0%, rgba(14, 15, 20, 0.94) 100%);
                backdrop-filter: blur(22px) saturate(185%);
                -webkit-backdrop-filter: blur(22px) saturate(185%);
                color: #f5f5f7;
                box-shadow: 0 12px 30px rgba(0, 0, 0, 0.52),
                            inset 0 1px 1px rgba(255, 255, 255, 0.34),
                            inset 0 -1px 1px rgba(0, 0, 0, 0.35);
                transition: transform 110ms var(--ease-out), border-color 0.18s ease, box-shadow 0.18s ease;
            }
            #douyin-sentinel-toggle.el-button:active { transform: scale(0.95); }
            @media (hover: hover) and (pointer: fine) {
                #douyin-sentinel-toggle.el-button:hover {
                    border-color: rgba(255, 255, 255, 0.28);
                    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.6),
                                inset 0 1px 1px rgba(255, 255, 255, 0.42);
                    color: #ffffff;
                }
            }
            .toggle-status { margin-left: 5px; color: var(--mint); font-size: 12px; font-weight: 500; }
            .chevron { margin-left: 4px; color: var(--muted); font-size: 11px; transition: transform 0.26s var(--ease-spring); }
            [aria-expanded="true"] .chevron { transform: rotate(180deg); }
            @media (prefers-reduced-motion: reduce) {
                *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }
            }
            @media (prefers-reduced-transparency: reduce) {
                .sentinel-card, #douyin-sentinel-toggle.el-button { backdrop-filter: none; -webkit-backdrop-filter: none; background: #16181f; }
            }
        `;
        root.appendChild(style);
        const mountNode = document.createElement('div');
        mountNode.id = 'douyin-sentinel-vue-root';
        root.appendChild(mountNode);

        const model = Vue.reactive({
            active: true,
            expanded: false,
            connected: false,
            roomText: `房间 ${roomId}`,
            toggleStatus: '等待响应',
            presetState: 'idle',
            presetMessage: '等待开始',
            productPresetState: 'idle',
            productPresetMessage: '等待配置',
            responseCount: 0,
            capturedCount: 0,
            sentCount: 0,
            rows: []
        });
        const component = {
            setup() {
                const togglePanel = () => {
                    model.expanded = !model.expanded;
                    updateHud();
                };
                const openSettings = () => {
                    const newUrl = prompt('设置本地总控服务地址', CONFIG.backendUrl);
                    if (newUrl && newUrl.trim()) {
                        CONFIG.backendUrl = newUrl.trim();
                        GM_setValue('backend_url', CONFIG.backendUrl);
                        showHudMessage('success', `已更新总控地址为 ${CONFIG.backendUrl}`);
                    }
                };
                return {
                    model,
                    togglePanel,
                    openSettings,
                    applyCompassPreset,
                    applyProductPreset
                };
            },
            template: `
                <div class="sentinel-frame" v-show="model.active">
                    <div class="toggle-row">
                        <el-button id="douyin-sentinel-toggle" type="default" :aria-expanded="String(model.expanded)" aria-controls="douyin-sentinel-panel" @click="togglePanel">
                            <strong>罗盘哨兵</strong><span class="toggle-status" id="douyin-sentinel-toggle-status">{{ model.toggleStatus }}</span><span class="chevron" aria-hidden="true">⌄</span>
                        </el-button>
                    </div>
                    <el-card v-show="model.expanded" class="sentinel-card" id="douyin-sentinel-panel" shadow="never" aria-labelledby="douyin-sentinel-title">
                        <header class="panel-head">
                            <div class="head-line">
                                <h2 id="douyin-sentinel-title">罗盘控制面板</h2>
                                <el-tag class="connection" :class="{ connected: model.connected }" size="small" effect="plain" id="douyin-sentinel-connection">{{ model.connected ? '总控已连接' : '等待总控连接' }}</el-tag>
                                <el-button class="settings" id="douyin-sentinel-settings" size="small" text @click="openSettings">总控设置</el-button>
                            </div>
                            <p class="room" id="douyin-sentinel-room">{{ model.roomText }}</p>
                        </header>
                        <div class="preset" ${productsOnly ? 'hidden' : ''}>
                            <div>
                                <strong>核心指标预设</strong>
                                <span class="preset-status" id="douyin-sentinel-preset-status" role="status" :data-state="model.presetState">{{ model.presetMessage }}</span>
                            </div>
                            <el-button class="start" id="douyin-sentinel-start" type="primary" size="small" :loading="model.presetState === 'configuring'" :disabled="model.presetState === 'waiting'" @click="applyCompassPreset">{{ model.presetState === 'ready' ? '重新配置' : '开始采集' }}</el-button>
                        </div>
                        <div class="preset" ${metricsOnly ? 'hidden' : ''}>
                            <div>
                                <strong>商品列表采集</strong>
                                <span class="preset-status" id="douyin-sentinel-product-status" role="status" :data-state="model.productPresetState">{{ model.productPresetMessage }}</span>
                            </div>
                            <el-button class="start" id="douyin-sentinel-product-start" type="primary" size="small" :loading="model.productPresetState === 'configuring'" @click="applyProductPreset">{{ model.productPresetState === 'ready' ? '重新配置商品' : '开始商品采集' }}</el-button>
                        </div>
                        <div class="counters">
                            <div class="counter"><div class="counter-label">监听响应</div><div class="counter-value" id="douyin-sentinel-response-count">{{ model.responseCount }}</div></div>
                            <div class="counter"><div class="counter-label">成功解析</div><div class="counter-value" id="douyin-sentinel-captured-count">{{ model.capturedCount }}</div></div>
                            <div class="counter"><div class="counter-label">已回传</div><div class="counter-value" id="douyin-sentinel-sent-count">{{ model.sentCount }}</div></div>
                        </div>
                        <el-scrollbar max-height="300px">
                            <div class="body">
                                <h3>各接口最新响应</h3>
                                <div id="douyin-sentinel-events">
                                    <p v-if="model.rows.length === 0" class="empty" id="douyin-sentinel-empty">等待罗盘页面返回目标接口数据</p>
                                    <details v-for="row in model.rows" :key="row.id" class="event" :data-route="row.id" :data-status="row.status">
                                        <summary>
                                            <span class="row-line"><strong>{{ row.label }}</strong><span class="meta">{{ row.meta }}</span><span class="status">{{ row.statusText }}</span></span>
                                            <span v-show="row.hasPayload" class="data-summary">{{ row.summary }}</span>
                                        </summary>
                                        <pre v-show="row.hasPayload" class="parsed" aria-label="解析数据">{{ row.parsedText }}</pre>
                                        <details v-show="row.hasPreview" class="raw"><summary>{{ row.rawLabel }}</summary><pre>{{ row.rawPreview }}</pre></details>
                                    </details>
                                </div>
                            </div>
                        </el-scrollbar>
                    </el-card>
                </div>
            `
        };
        const app = Vue.createApp(component);
        app.use(ElementPlus);
        app.mount(mountNode);
        hud = { host, root, model, app, vue: true };
        root.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && model.expanded) {
                event.stopPropagation();
                model.expanded = false;
                Vue.nextTick(() => root.querySelector('#douyin-sentinel-toggle')?.focus());
            }
        });
        document.body.appendChild(host);
        updateHud();
    }

    function createLegacyHud() {

        const host = document.createElement('div');
        host.id = 'douyin-sentinel-hud';
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = `
            <style>
                :host {
                    position: fixed;
                    left: max(12px, min(666px, calc(100vw - 428px)));
                    top: 50px;
                    z-index: 2147483647;
                    font: 13px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif;
                    color: #f5f5f7;
                    color-scheme: dark;
                    --muted: #8e8e93;
                    --line: rgba(255, 255, 255, 0.08);
                    --mint: #30d158;
                    --mint-glow: rgba(48, 209, 88, 0.32);
                    --amber: #ff9f0a;
                    --mono: ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace;
                    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
                    --ease-spring: cubic-bezier(0.22, 1, 0.36, 1);
                }
                *, *::before, *::after { box-sizing: border-box; }
                :host([hidden]), [hidden] { display: none !important; }
                button { font: inherit; cursor: pointer; color: inherit; touch-action: manipulation; }
                button:focus-visible, summary:focus-visible { outline: 2px solid var(--mint); outline-offset: 3px; }
                #douyin-sentinel-toggle {
                    display: flex;
                    align-items: center;
                    gap: 10px;
                    margin: 0 0 10px 0;
                    padding: 10px 18px;
                    border-radius: 9999px;
                    border: 1px solid rgba(255, 255, 255, 0.18);
                    background: linear-gradient(180deg, rgba(28, 30, 38, 0.86) 0%, rgba(14, 15, 20, 0.94) 100%);
                    backdrop-filter: blur(22px) saturate(185%);
                    -webkit-backdrop-filter: blur(22px) saturate(185%);
                    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.52),
                                inset 0 1px 1px rgba(255, 255, 255, 0.34),
                                inset 0 -1px 1px rgba(0, 0, 0, 0.35);
                    color: #f5f5f7;
                    transition: transform 110ms var(--ease-out), border-color 0.18s ease, box-shadow 0.18s ease;
                }
                #douyin-sentinel-toggle:active, .settings:active { transform: scale(0.95); }
                @media (hover: hover) and (pointer: fine) {
                    #douyin-sentinel-toggle:hover {
                        border-color: rgba(255, 255, 255, 0.28);
                        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.6), inset 0 1px 1px rgba(255, 255, 255, 0.42);
                        color: #ffffff;
                    }
                    .settings:hover { background: rgba(255, 255, 255, 0.12); color: #ffffff; }
                }
                .toggle-status { color: var(--mint); font-size: 12px; font-weight: 500; }
                .chevron {
                    width: 7px;
                    height: 7px;
                    margin: 4px 1px 0 2px;
                    border-top: 1.5px solid var(--muted);
                    border-right: 1.5px solid var(--muted);
                    transform: rotate(-45deg);
                    transition: transform 0.26s var(--ease-spring);
                }
                [aria-expanded="true"] .chevron { margin-top: -3px; transform: rotate(135deg); }
                ${collectionPanelStyle}
                .panel {
                    display: flex;
                    flex-direction: column;
                    width: min(404px, calc(100vw - 36px));
                    max-height: min(600px, calc(100dvh - 115px));
                    overflow: hidden;
                    border: 1px solid rgba(255, 255, 255, 0.15);
                    border-radius: 20px;
                    background: linear-gradient(180deg, rgba(24, 26, 32, 0.82) 0%, rgba(12, 13, 17, 0.92) 100%);
                    backdrop-filter: blur(28px) saturate(185%);
                    -webkit-backdrop-filter: blur(28px) saturate(185%);
                    box-shadow: 0 28px 64px rgba(0, 0, 0, 0.65),
                                inset 0 1px 1px 0 rgba(255, 255, 255, 0.34),
                                inset 0 -1px 2px 0 rgba(0, 0, 0, 0.45);
                    transform-origin: top left;
                    transition: transform 0.34s var(--ease-spring), opacity 0.22s var(--ease-out);
                }
                @starting-style {
                    .panel {
                        opacity: 0;
                        transform: translateY(-10px) scale(0.92);
                    }
                }
                .panel-head { padding: 16px 18px 14px; border-bottom: 1px solid var(--line); }
                .head-line, .row-line { display: flex; align-items: center; gap: 8px; }
                h2 { margin: 0 auto 0 0; font-size: 16px; font-weight: 600; line-height: 1.3; letter-spacing: -0.015em; color: #f5f5f7; }
                .connection {
                    flex: none;
                    font-size: 11px;
                    font-weight: 600;
                    letter-spacing: 0.015em;
                    color: var(--amber);
                    padding: 3px 9px;
                    border-radius: 9999px;
                    border: 1px solid rgba(255, 159, 10, 0.32);
                    background: rgba(255, 159, 10, 0.12);
                }
                .connection[data-connected="true"] {
                    color: var(--mint);
                    border-color: rgba(48, 209, 88, 0.38);
                    background: rgba(48, 209, 88, 0.14);
                }
                .settings {
                    padding: 4px 10px;
                    border: 1px solid rgba(255, 255, 255, 0.12);
                    border-radius: 9999px;
                    background: rgba(255, 255, 255, 0.06);
                    color: #d1d1d6;
                    font-size: 11px;
                    transition: transform 100ms var(--ease-out), background-color 0.16s ease, color 0.16s ease;
                }
                .room { margin: 6px 0 0; color: var(--muted); overflow-wrap: anywhere; font-size: 12px; letter-spacing: 0.01em; }
                .preset {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 12px;
                    padding: 12px 18px;
                    border-bottom: 1px solid var(--line);
                    background: rgba(255, 255, 255, 0.02);
                }
                .preset strong { display: block; font-size: 13px; font-weight: 600; color: #f5f5f7; }
                .preset-status { display: block; margin-top: 2px; color: var(--muted); font-size: 11px; letter-spacing: 0.015em; }
                .preset-status[data-state="ready"] { color: var(--mint); }
                .preset-status[data-state="error"] { color: var(--amber); }
                .start {
                    flex: none;
                    min-width: 88px;
                    padding: 7px 14px;
                    border: none;
                    border-radius: 9999px;
                    background: var(--mint);
                    color: #06180b;
                    font-weight: 600;
                    font-size: 12px;
                    transition: transform 100ms var(--ease-out), background-color 0.16s ease, box-shadow 0.16s ease;
                }
                .start:active:not(:disabled) { transform: scale(0.95); }
                @media (hover: hover) and (pointer: fine) {
                    .start:hover:not(:disabled) {
                        background: #42df6a;
                        box-shadow: 0 4px 14px var(--mint-glow);
                    }
                }
                .start:disabled { opacity: .62; cursor: wait; }
                .counters {
                    display: grid;
                    grid-template-columns: repeat(3, 1fr);
                    margin: 0;
                    border-bottom: 1px solid var(--line);
                    background: rgba(0, 0, 0, 0.28);
                }
                .counters > div { padding: 10px 12px 11px 18px; }
                .counters > div + div { border-left: 1px solid var(--line); }
                dt { color: var(--muted); font-size: 11px; letter-spacing: 0.02em; }
                dd { margin: 2px 0 0; font: 600 21px/1.2 var(--mono); font-variant-numeric: tabular-nums; color: #f5f5f7; }
                .counters > div:first-child dd { color: var(--mint); }
                .body { min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 12px 18px 16px; }
                h3 { margin: 0 0 8px; color: var(--muted); font-size: 11px; font-weight: 600; letter-spacing: 0.02em; }
                .empty {
                    margin: 0;
                    padding: 16px 14px;
                    color: var(--muted);
                    border: 1px dashed rgba(255, 255, 255, 0.16);
                    border-radius: 12px;
                    background: rgba(255, 255, 255, 0.025);
                    font-size: 12px;
                    text-align: center;
                }
                .event { border-bottom: 1px solid var(--line); }
                .event:last-child { border-bottom: none; }
                .event > summary { cursor: pointer; list-style: none; padding: 9px 0; transition: transform 100ms var(--ease-out); }
                .event > summary:active { transform: scale(0.99); }
                .event > summary::-webkit-details-marker { display: none; }
                .row-line > strong { margin-right: auto; font-size: 12px; color: #f5f5f7; }
                .row-line::after { content: "+"; width: 12px; text-align: center; color: var(--muted); }
                .event[open] .row-line::after { content: "−"; }
                .meta { color: var(--muted); font: 11px/1.5 var(--mono); font-variant-numeric: tabular-nums; }
                .status { color: var(--amber); font-size: 11px; letter-spacing: 0.015em; }
                .event[data-status="parsed"] .status { color: var(--mint); }
                .data-summary { display: block; color: #d1d1d6; font-size: 12px; margin-top: 3px; overflow-wrap: anywhere; }
                .raw { margin: 0 0 11px; color: var(--muted); font-size: 11px; }
                .raw > summary { cursor: pointer; }
                pre {
                    max-height: 225px;
                    overflow: auto;
                    padding: 10px;
                    margin: 4px 0 8px;
                    border: 1px solid var(--line);
                    border-radius: 10px;
                    background: rgba(0, 0, 0, 0.45);
                    color: #d1d1d6;
                    font: 11px/1.55 var(--mono);
                    white-space: pre-wrap;
                    overflow-wrap: anywhere;
                    user-select: text;
                }
                @media (prefers-reduced-motion: reduce) {
                    *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }
                }
                @media (prefers-reduced-transparency: reduce) {
                    .panel, #douyin-sentinel-toggle { backdrop-filter: none; -webkit-backdrop-filter: none; background: #16181f; }
                }
            </style>
            <button id="douyin-sentinel-toggle" type="button" aria-controls="douyin-sentinel-panel" aria-expanded="false">
                <strong>罗盘哨兵</strong>
                <span class="toggle-status" id="douyin-sentinel-toggle-status"></span>
                <span class="chevron" aria-hidden="true"></span>
            </button>
            <section class="panel" id="douyin-sentinel-panel" aria-labelledby="douyin-sentinel-title" hidden>
                <header class="panel-head">
                    <div class="head-line">
                        <h2 id="douyin-sentinel-title">罗盘控制面板</h2>
                        <span class="connection" id="douyin-sentinel-connection"></span>
                        <button class="settings" id="douyin-sentinel-settings" type="button">总控设置</button>
                    </div>
                    <p class="room" id="douyin-sentinel-room"></p>
                </header>
                <div class="preset" ${productsOnly ? 'hidden' : ''}>
                    <div>
                        <strong>核心指标预设</strong>
                        <span class="preset-status" id="douyin-sentinel-preset-status" role="status">等待开始</span>
                    </div>
                    <button class="start" id="douyin-sentinel-start" type="button">开始采集</button>
                </div>
                <div class="preset" ${metricsOnly ? 'hidden' : ''}>
                    <div>
                        <strong>商品列表采集</strong>
                        <span class="preset-status" id="douyin-sentinel-product-status" role="status">等待配置</span>
                    </div>
                    <button class="start" id="douyin-sentinel-product-start" type="button">开始商品采集</button>
                </div>
                <dl class="counters">
                    <div><dt>监听响应</dt><dd id="douyin-sentinel-response-count">0</dd></div>
                    <div><dt>成功解析</dt><dd id="douyin-sentinel-captured-count">0</dd></div>
                    <div><dt>已回传</dt><dd id="douyin-sentinel-sent-count">0</dd></div>
                </dl>
                <div class="body">
                    <h3>各接口最新响应</h3>
                    <div id="douyin-sentinel-events">
                        <p class="empty" id="douyin-sentinel-empty">等待罗盘页面返回目标接口数据</p>
                    </div>
                </div>
            </section>
        `;
        const find = name => root.querySelector(`#douyin-sentinel-${name}`);
        hud = {
            host,
            root,
            panel: find('panel'),
            toggle: find('toggle'),
            toggleStatus: find('toggle-status'),
            connection: find('connection'),
            room: find('room'),
            start: find('start'),
            presetStatus: find('preset-status'),
            productStart: find('product-start'),
            productStatus: find('product-status'),
            responseCount: find('response-count'),
            capturedCount: find('captured-count'),
            sentCount: find('sent-count'),
            events: find('events'),
            empty: find('empty'),
            rows: new Map()
        };

        function setExpanded(expanded) {
            hud.toggle.setAttribute('aria-expanded', String(expanded));
            hud.panel.hidden = !expanded;
            updateHud();
        }

        hud.toggle.addEventListener('click', () => setExpanded(hud.panel.hidden));
        if (!productsOnly) hud.start.addEventListener('click', applyCompassPreset);
        if (!metricsOnly) hud.productStart.addEventListener('click', applyProductPreset);
        root.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && !hud.panel.hidden) {
                event.stopPropagation();
                setExpanded(false);
                hud.toggle.focus();
            }
        });
        find('settings').addEventListener('click', () => {
            const newUrl = prompt('设置本地总控服务地址', CONFIG.backendUrl);
            if (newUrl && newUrl.trim()) {
                CONFIG.backendUrl = newUrl.trim();
                GM_setValue('backend_url', CONFIG.backendUrl);
                alert(`已更新总控地址为 ${CONFIG.backendUrl}`);
            }
        });

        document.body.appendChild(host);
        updateHud();
    }

    function describePayload(payload) {
        switch (payload.eventType) {
            case 'CORE_METRICS': {
                const amount = panelMoney.format(payload.gmv_amount_yuan);
                return `成交金额 ${amount}  在线 ${payload.online_viewers_count} 人  成交 ${payload.pay_combo_orders_count} 件`;
            }
            case 'ROOM_BASE_INFO':
                return [payload.shopName, payload.liveStatusText, payload.liveStartTime].filter(Boolean).join('  ');
            case 'EXPLAINING_PRODUCT':
                return payload.isExplaining ? payload.productName || '正在讲解' : '当前未讲解商品';
            case 'PRODUCT_LIST':
                return `${payload.products.length} 个商品  ${payload.sort.field === 'pay_amt' && payload.sort.order === 'desc' ? '累计支付金额倒序' : '等待支付金额倒序'}`;
            case 'LIVE_COMMENTS':
                return `${payload.comments.length} 条评论`;
            case 'COMMENT_CLUSTER':
                return `${payload.clusters.length} 个评论关键词`;
            default:
                return '';
        }
    }

    function renderResponse(route, observation) {
        let row = hud.rows.get(route.id);
        if (!row) {
            const element = document.createElement('details');
            element.className = 'event';
            element.dataset.route = route.id;
            element.innerHTML = `
                <summary>
                    <span class="row-line"><strong></strong><span class="meta"></span><span class="status"></span></span>
                    <span class="data-summary"></span>
                </summary>
                <pre class="parsed" aria-label="解析数据"></pre>
                <details class="raw"><summary>原始响应</summary><pre></pre></details>
            `;
            element.querySelector('strong').textContent = route.label;
            hud.events.appendChild(element);
            row = {
                element,
                meta: element.querySelector('.meta'),
                status: element.querySelector('.status'),
                summary: element.querySelector('.data-summary'),
                parsed: element.querySelector('.parsed'),
                raw: element.querySelector('.raw'),
                rawLabel: element.querySelector('.raw summary'),
                rawPreview: element.querySelector('.raw pre'),
                observation: null
            };
            hud.rows.set(route.id, row);
        }
        if (row.observation === observation) return;

        row.observation = observation;
        row.element.dataset.status = observation.status;
        const channel = observation.channel === 'fetch' ? 'Fetch' : 'XHR';
        row.meta.textContent = `${panelTime.format(observation.observedAt)}  ${channel}`;
        row.status.textContent = [captureStatus[observation.status], observation.responseCode].filter(Boolean).join(' ');
        row.summary.hidden = !observation.payload;
        row.summary.textContent = observation.payload ? sanitizeText(describePayload(observation.payload)) : '';
        row.parsed.hidden = !observation.payload;
        row.parsed.textContent = observation.payload ? sanitizeText(JSON.stringify(observation.payload, null, 2)) : '';
        row.raw.hidden = !observation.preview;
        row.rawLabel.textContent = observation.truncated ? '原始响应（前 12,000 字符）' : '原始响应';
        row.rawPreview.textContent = sanitizeText(observation.preview);
    }

    function compassCollectionStatus() {
        const title = roleLabel || '直播罗盘';
        if (presetState === 'configuring' || presetState === 'waiting') {
            return { title, message: presetMessage, state: presetState === 'waiting' ? 'waiting' : 'running' };
        }
        const products = state.productCollection;
        if (productPresetState === 'configuring' || (products.configurationReady && products.awaitingInitial)) {
            return { title, message: productPresetMessage, state: productPresetState === 'configuring' ? 'running' : 'waiting' };
        }
        if (presetError && (presetState === 'error' || productPresetState === 'error')) {
            return { title, message: presetError, state: 'error' };
        }
        if (!state.capturedCount) return null;
        const reports = products.configurationReady ? ` 商品 ${products.reportSequence} 次` : '';
        return { title, message: `已采集 ${state.capturedCount} 条 已回传 ${state.sentCount} 条${reports}`, state: 'running' };
    }

    function updateHud() {
        if (!hud) return;
        hud.host.hidden = !isActiveLivePage();
        const collectionStatus = hud.host.hidden ? null : compassCollectionStatus();
        hud.host.dataset.collecting = String(Boolean(collectionStatus));
        renderCollectionStatus(collectionStatus);
        if (hud.host.hidden) return;

        if (hud.vue) {
            const model = hud.model;
            model.active = true;
            model.toggleStatus = state.responseCount > 0 ? `响应 ${state.responseCount}` : '等待响应';
            if (!model.expanded) return;
            model.connected = state.connected;
            model.presetState = presetState;
            model.presetMessage = presetMessage;
            model.productPresetState = productPresetState;
            model.productPresetMessage = productPresetMessage;
            model.roomText = sanitizeText([state.shopName, `房间 ${roomId}`].filter(Boolean).join('  '));
            model.responseCount = state.responseCount;
            model.capturedCount = state.capturedCount;
            model.sentCount = state.sentCount;
            model.rows = captureRoutes.flatMap(route => {
                const observation = state.latestResponses.get(route.id);
                if (!observation) return [];
                const channel = observation.channel === 'fetch' ? 'Fetch' : 'XHR';
                const payload = observation.payload;
                return [{
                    id: route.id,
                    label: route.label,
                    status: observation.status,
                    meta: `${panelTime.format(observation.observedAt)}  ${channel}`,
                    statusText: [captureStatus[observation.status], observation.responseCode].filter(Boolean).join(' '),
                    hasPayload: Boolean(payload),
                    summary: payload ? sanitizeText(describePayload(payload)) : '',
                    parsedText: payload ? sanitizeText(JSON.stringify(payload, null, 2)) : '',
                    hasPreview: Boolean(observation.preview),
                    rawLabel: observation.truncated ? '原始响应（前 12,000 字符）' : '原始响应',
                    rawPreview: sanitizeText(observation.preview)
                }];
            });
            return;
        }

        hud.toggleStatus.textContent = state.responseCount > 0 ? `响应 ${state.responseCount}` : '等待响应';
        if (hud.panel.hidden) return;

        hud.connection.textContent = state.connected ? '总控已连接' : '等待总控连接';
        hud.connection.dataset.connected = String(state.connected);
        hud.start.disabled = presetState === 'configuring' || presetState === 'waiting';
        hud.start.textContent = presetState === 'ready' ? '重新配置' : '开始采集';
        if (hud.presetStatus.dataset.state !== presetState || hud.presetStatus.textContent !== presetMessage) {
            hud.presetStatus.dataset.state = presetState;
            hud.presetStatus.textContent = presetMessage;
        }
        hud.productStart.disabled = productPresetState === 'configuring';
        hud.productStart.textContent = productPresetState === 'ready' ? '重新配置商品' : '开始商品采集';
        if (hud.productStatus.dataset.state !== productPresetState || hud.productStatus.textContent !== productPresetMessage) {
            hud.productStatus.dataset.state = productPresetState;
            hud.productStatus.textContent = productPresetMessage;
        }
        const room = `房间 ${roomId}`;
        hud.room.textContent = sanitizeText([state.shopName, room].filter(Boolean).join('  '));
        hud.responseCount.textContent = String(state.responseCount);
        hud.capturedCount.textContent = String(state.capturedCount);
        hud.sentCount.textContent = String(state.sentCount);
        hud.empty.hidden = state.responseCount > 0;
        for (const route of captureRoutes) {
            const observation = state.latestResponses.get(route.id);
            if (observation) renderResponse(route, observation);
        }
    }

    function refreshHudForLocation() {
        if (hud) updateHud();
        else createHud();
    }

    window.addEventListener('popstate', refreshHudForLocation);
    browserWindow.navigation?.addEventListener('currententrychange', refreshHudForLocation);

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', createHud);
    } else {
        createHud();
    }
    setTimeout(createHud, 1000);

    async function startFromDashboard(products) {
        if (!isActiveLivePage()) throw new Error('罗盘房间已切换');
        if (presetState === 'configuring' || presetState === 'waiting' || productPresetState === 'configuring') {
            throw new Error('罗盘正在配置指标，请稍后重试');
        }
        if (products) {
            await applyProductPreset();
            if (!state.productCollection.configurationReady) throw new Error(productPresetMessage || '商品指标配置失败');
            if (productsOnly) {
                await waitForPreset(() => !state.productCollection.awaitingInitial, 20000, '等待商品数据超时，请重试');
            }
            return { message: '已开启商品采集' };
        }
        await applyCompassPreset();
        if (presetState !== 'ready') throw new Error(presetMessage || '罗盘指标配置失败');
        return { message: '罗盘八项指标已就绪' };
    }

    const stopCommands = startCollectionCommands({
        kind: 'compass', active: isActiveLivePage,
        launch, onStream,
        label: () => [state.shopName, `直播间 ${roomId}`, roleLabel].filter(Boolean).join(' '),
        handlers: {
            ...(!productsOnly && { 'compass.metrics.start': () => startFromDashboard(false) }),
            ...(!metricsOnly && { 'compass.products.start': () => startFromDashboard(true) })
        }
    });

    log(`抖音电商罗盘哨兵 v${CONFIG.version} 已注入就绪`);
})();

// 千川素材重放当前店铺的页面请求，乘方使用页面控件查询。
(() => {
    'use strict';

    const origin = 'https://qianchuan.jinritemai.com';
    if (window.location.origin !== origin) return;

    const defaultAccounts = {
        'chikoku鞋类旗舰店': '74044191239',
        'chikoku女鞋旗舰店': '91073750640',
        'chikoku官方旗舰店': '32375266730'
    };
    const shops = Object.keys(defaultAccounts);
    const materialPage = '/dataV3/roi2-material-analysis';
    const productPage = '/overall-prom';
    const prefix = 'xiaozhushou:qianchuan:v1';
    const jobKey = `${prefix}:job`;
    const settingsKey = `${prefix}:settings`;
    const cacheGenerationKey = `${prefix}:cache-generation`;
    const archiveKinds = new Set(['materials', 'products', 'associations', 'performance', 'performance-sync']);
    const materialPageSize = 100;
    const materialDetailLimit = 50;
    const defaultConcurrency = 10;
    const pageBatchDelay = 300;
    const replayTimeout = 20000;
    const paths = {
        material: '/ad/api/data/v1/common/statQuery',
        plans: '/ad/api/pmc/v1/uni-promotion/ad/list-required',
        planOptional: '/ad/api/pmc/v1/uni-promotion/ad/list-optional',
        summary: '/ad/api/pmc/v1/uni-promotion/ad/list-summary'
    };
    const shanghaiDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
    const account = () => new URL(window.location.href).searchParams.get('aavid');
    const cacheGeneration = () => GM_getValue(cacheGenerationKey, '');
    const readJob = () => {
        const job = JSON.parse(sessionStorage.getItem(jobKey) || 'null');
        if (!job) return null;
        job.cacheGeneration ??= '';
        if (job.cacheGeneration === cacheGeneration()) return job;
        sessionStorage.removeItem(jobKey);
        return null;
    };
    const writeJob = (job) => {
        const generation = cacheGeneration();
        if (!generation.endsWith(':clearing') && (job.cacheGeneration ?? generation) === generation) {
            sessionStorage.setItem(jobKey, JSON.stringify({ ...job, cacheGeneration: generation }));
        }
    };
    const pendingJob = readJob();
    if (pendingJob?.shops.some((shop) => !shops.includes(shop))) sessionStorage.removeItem(jobKey);

    const pageWindow = typeof unsafeWindow === 'object' ? unsafeWindow : window;
    const currency = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const today = () => shanghaiDate.format(new Date());
    const dateStart = (date) => `${date} 00:00:00`;
    const dateEnd = (date) => `${date} 23:59:59`;
    const records = [];
    const pendingPlanRequests = new Set();
    let querySequence = 0;
    let showStatus = () => {};
    let showToast = () => {};
    let renderArchive = () => {};
    let livePerformanceAbort;

    function offsetDay(date, offset) {
        return new Date(Date.parse(`${date}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
    }

    function archiveKey(type, shop, date, keyword = '') {
        return JSON.stringify([prefix, type, shop, date, keyword]);
    }

    function clearQianchuanCache() {
        const nextGeneration = crypto.randomUUID();
        GM_setValue(cacheGenerationKey, `${nextGeneration}:clearing`);
        try {
            livePerformanceAbort?.abort();
            sessionStorage.removeItem(jobKey);
            records.length = 0;
            pendingPlanRequests.clear();
            let removed = 0;
            for (const key of GM_listValues()) {
                if (!key.startsWith(`["${prefix}",`)) continue;
                let kind;
                try {
                    [, kind] = JSON.parse(key);
                } catch { continue; }
                if (!archiveKinds.has(kind)) continue;
                GM_deleteValue(key);
                if (kind !== 'performance-sync') removed++;
            }
            return removed;
        } finally {
            GM_setValue(cacheGenerationKey, nextGeneration);
        }
    }

    function businessData(value) {
        if (Array.isArray(value)) return value.map(businessData);
        if (value && typeof value === 'object') {
            return Object.fromEntries(Object.entries(value)
                .filter(([key]) => !/^(?:sessionid|secureuid|secuid|auth|authorization|(?:request|response)?headers|verifyfp|fp|abogus|adcreatorinfo|creatoruserid|proto|prototype|constructor)$|cookie|token|secret|credential|password|signature|phone|email/i
                    .test(key.replace(/[^a-z0-9]/gi, '')))
                .map(([key, item]) => [key, businessData(item)]));
        }
        if (typeof value !== 'string') return value;
        if (/^\s*[{\[]/.test(value)) {
            try { return JSON.stringify(businessData(JSON.parse(value))); } catch {}
        }
        return value.replace(/(?:https?:)?\/\/[^\s<>"']+|https?%3a%2f%2f[^\s<>"']+|data:(?:image|video|audio)\/[^\s<>"']+/gi, '〔链接已省略〕');
    }

    function statRow(row, idKey, nameKey) {
        const id = row?.Dimensions?.[idKey]?.Value;
        if (typeof id !== 'string' || !id.trim()) throw new Error('千川记录缺少有效 ID');
        return {
            id,
            name: typeof row.Dimensions[nameKey]?.Value === 'string' ? businessData(row.Dimensions[nameKey].Value) : id,
            dimensions: businessData(row.Dimensions),
            metrics: businessData(row.Metrics ?? {}),
            ...(row.Fields && Object.keys(row.Fields).length ? { fields: businessData(row.Fields) } : {})
        };
    }

    function statSummary(stats) {
        const total = Array.isArray(stats.Totals) ? stats.Totals[0] : stats.Totals;
        return businessData(total?.Metrics ?? total ?? {});
    }

    const qianchuanBackendSetting = () => GM_getValue('backend_url', 'http://127.0.0.1:28888');

    async function postQianchuanJson(path, payload, backendSetting = qianchuanBackendSetting()) {
        const backend = new URL(backendSetting);
        if (!['http:', 'https:'].includes(backend.protocol) || !['127.0.0.1', 'localhost'].includes(backend.hostname)
            || backend.username || backend.password) throw new Error('后台地址需要使用本机地址');
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'POST',
                url: new URL(path, backend).href,
                headers: { 'Content-Type': 'application/json' },
                data: JSON.stringify(payload),
                anonymous: true,
                redirect: 'error',
                timeout: 8000,
                onload: (response) => {
                    if (response.status >= 200 && response.status < 300) resolve(response);
                    else reject(new Error(`后台同步失败（HTTP ${response.status}）`));
                },
                onerror: () => reject(new Error('后台连接失败')),
                ontimeout: () => reject(new Error('后台同步超时')),
                onabort: () => reject(new Error('后台同步中止'))
            });
        });
    }

    async function syncSnapshot(shop, date, kind, archive) {
        const { collectedAt, ...data } = archive;
        const archiveData = kind === 'materials' && Array.isArray(data.rows) ? data : businessData(data);
        await postQianchuanJson('/api/qianchuan/snapshots', { shop, date, kind, collectedAt, data: archiveData });
    }

    const livePerformanceUploads = new Map();
    const livePerformanceRevision = (report) => report.archiveRevision
        ?? JSON.stringify([report.collectedAt, report.startDate, report.endDate]);

    function livePerformanceSyncKey(key, report) {
        const [, , shop, date] = JSON.parse(key);
        return archiveKey('performance-sync', shop, date, JSON.stringify([key, livePerformanceRevision(report)]));
    }

    function livePerformanceSyncState(key, report) {
        const state = report && GM_getValue(livePerformanceSyncKey(key, report), null);
        if (!state || state.generation !== cacheGeneration() || state.backend !== qianchuanBackendSetting()) return {};
        return { syncedAt: state.syncedAt, syncError: state.syncError };
    }

    async function syncLivePerformanceArchive(key, shop, archiveDate, report) {
        const [scope, kind, storedShop, storedDate] = JSON.parse(key);
        if (scope !== prefix || kind !== 'performance' || storedShop !== shop || storedDate !== archiveDate) {
            throw new Error('直播业绩归档与店铺或日期不匹配');
        }
        const generation = cacheGeneration();
        const backend = qianchuanBackendSetting();
        const revision = livePerformanceRevision(report);
        function currentReport() {
            if (cacheGeneration() !== generation || generation.endsWith(':clearing') || backend !== qianchuanBackendSetting()) return null;
            const current = GM_getValue(key, null);
            return current && livePerformanceRevision(current) === revision ? current : null;
        }
        const current = currentReport();
        if (!current) return 'superseded';

        // Keep late upload callbacks from overwriting a newly collected report in another tab.
        const stateKey = livePerformanceSyncKey(key, current);
        const requestKey = JSON.stringify([stateKey, generation, backend]);
        if (livePerformanceUploads.has(requestKey)) return livePerformanceUploads.get(requestKey);
        const upload = (async () => {
            const { collectedAt, startDate, endDate, rows } = current;
            try {
                if (!Number.isFinite(Date.parse(collectedAt)) || !Array.isArray(rows)) throw new Error('直播业绩归档缺少采集时间或明细');
                const details = rows.map(({ date, time, cost, gmv, refundRate1h }) => ({ date, time, cost, gmv, refundRate1h }));
                const response = await postQianchuanJson('/api/qianchuan/live-performance', {
                    shop, date: archiveDate, collectedAt, data: { startDate, endDate, rows: details }
                }, backend);
                if (!currentReport()) return 'superseded';
                let result;
                try { result = JSON.parse(response.responseText); } catch {}
                if (result?.status === 'ok' && result.outcome === 'stale') {
                    GM_setValue(stateKey, { generation, backend, syncError: '后台已有较新的直播业绩' });
                    return 'superseded';
                }
                if (result?.status !== 'ok' || !['accepted', 'up-to-date'].includes(result.outcome)
                    || Date.parse(result.collectedAt) !== Date.parse(collectedAt)) {
                    throw new Error('后台未确认直播业绩已保存');
                }
                GM_setValue(stateKey, { generation, backend, syncedAt: new Date().toISOString() });
                return 'synced';
            } catch (error) {
                if (!currentReport()) return 'superseded';
                GM_setValue(stateKey, { generation, backend, syncError: error.message });
                throw error;
            }
        })();
        livePerformanceUploads.set(requestKey, upload);
        try { return await upload; }
        finally { livePerformanceUploads.delete(requestKey); }
    }

    function materialFilter(body, field) {
        const filters = body.Filters?.Conditions;
        const filter = Array.isArray(filters) && filters.find((item) => item?.Field === field);
        return filter?.Values?.length === 1 ? String(filter.Values[0]) : '';
    }

    function isPushVideo(body) {
        return materialFilter(body, 'marketing_goal') === '1' && materialFilter(body, 'material_type') === '3';
    }

    async function archiveAssociation(queryInfo, response) {
        const { body, shop } = queryInfo;
        const startDate = body.StartTime?.slice(0, 10);
        const endDate = body.EndTime?.slice(0, 10);
        const id = materialFilter(body, 'material_id');
        const stats = response?.data?.StatsData;
        if (!stats || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)
            || startDate > endDate || !id.trim()) return;
        const total = parseCount(stats.TotalCount, '关联商品总数');
        const offset = parseCount(body.PageParams?.Offset, '关联商品分页');
        const rows = stats.Rows ?? (total === 0 ? [] : null);
        if (!Array.isArray(rows) || offset + rows.length > total || (!rows.length && offset < total)) return;
        const key = archiveKey('associations', shop, endDate);
        const existing = GM_getValue(key, null);
        const items = (existing?.items ?? []).map((item) => ({ collectedAt: existing.collectedAt, ...item }));
        const matches = (item) => item.id === id && item.startDate === startDate && item.endDate === endDate;
        const previous = items.find(matches);
        const productMap = new Map(previous?.total === total ? previous.associatedProducts.map((item) => [item.id, item]) : []);
        for (const row of rows) {
            const item = statRow(row, 'qianchuan_product_id', 'qianchuan_product_name');
            productMap.set(item.id, item);
        }
        const daily = startDate === endDate ? GM_getValue(archiveKey('materials', shop, endDate), null) : null;
        const collectedAt = new Date().toISOString();
        const item = {
            id, startDate, endDate, name: daily?.items?.find((item) => item.id === id)?.name || id,
            associatedProducts: [...productMap.values()], total, captured: productMap.size,
            complete: productMap.size === total, summary: statSummary(stats), collectedAt
        };
        const archive = { collectedAt, items: [item, ...items.filter((item) => !matches(item))] };
        GM_setValue(key, archive);
        if (!readJob()) renderArchive();
        await syncSnapshot(shop, endDate, 'associations', { collectedAt, items: [item] });
        if (queryInfo.cacheGeneration === cacheGeneration() && !readJob()) {
            showStatus(item.complete ? '关联商品明细已同步' : `关联商品已同步 ${item.captured}/${total} 条`, false, 'products');
        }
    }

    function query(method, input, rawBody) {
        let url;
        let body;
        try {
            url = new URL(input, window.location.href);
            if (String(method).toUpperCase() !== 'POST' || url.origin !== origin || !Object.values(paths).includes(url.pathname)) return;
            body = JSON.parse(rawBody);
        } catch {
            return;
        }
        if (!body || typeof body !== 'object') return;
        let requestFrom;
        if (url.pathname === paths.material) {
            requestFrom = body.reqFrom ?? url.searchParams.get('reqFrom');
            if (requestFrom === 'roi2-material-analysis-associated-product' && body.DataSetKey === 'roi2_product_analysis' && isPushVideo(body)) {
                const shop = currentShop();
                const expectedAccount = account();
                const generation = cacheGeneration();
                if (generation.endsWith(':clearing') || !shops.includes(shop) || materialFilter(body, 'advertiser_id') !== expectedAccount) return;
                return { path: url.pathname, account: expectedAccount, shop, body, association: true, cacheGeneration: generation };
            }
            if (body.DataSetKey !== 'roi2_video_material_analysis' || requestFrom !== 'roi2_material_list') return;
        }
        const job = readJob();
        if (!job) return;
        const info = { path: url.pathname, account: url.searchParams.get('aavid') || account(), jobId: job.id, body, requestFrom, sequence: ++querySequence };
        if (collectionPhase(job) === 'products' && (info.path === paths.summary || info.path === paths.plans)) {
            pendingPlanRequests.add(info);
        }
        return info;
    }

    function record(queryInfo, status, response) {
        pendingPlanRequests.delete(queryInfo);
        if (queryInfo.association) {
            if (status === 200 && String(response?.status_code) === '0' && queryInfo.account === account()
                && queryInfo.shop === currentShop() && queryInfo.cacheGeneration === cacheGeneration()) {
                void archiveAssociation(queryInfo, response).catch((error) => {
                    if (queryInfo.cacheGeneration === cacheGeneration() && !readJob()) {
                        showStatus(`关联商品明细处理失败 ${error.message}`, true, 'products');
                    }
                });
            }
            return;
        }
        const existingJob = readJob();
        if (!existingJob || existingJob.id !== queryInfo.jobId || queryInfo.account !== account()) return;
        records.push({ ...queryInfo, status, response });
        if (records.length > 100) records.shift();
    }

    function replayTemplateJob(method, input) {
        if (String(method).toUpperCase() !== 'POST') return;
        const job = readJob();
        if (!job) return;
        try {
            const url = new URL(input, window.location.href);
            const advertiser = url.searchParams.get('aavid');
            if (url.origin !== origin || !advertiser || advertiser !== account()) return;
            const phase = collectionPhase(job);
            if ((phase === 'materials' && url.pathname === paths.material)
                || (phase === 'products' && [paths.plans, paths.planOptional, paths.summary].includes(url.pathname))) return job.id;
        } catch {}
    }

    function isReplayTemplate(info, jobId) {
        if (!info || info.jobId !== jobId) return false;
        if (info.path === paths.plans || info.path === paths.planOptional) return true;
        if (info.requestFrom !== 'roi2_material_list' || !isPushVideo(info.body)) return false;
        const { body, account: advertiser } = info;
        const filter = body.Filters.Conditions.find((item) => item?.Field === 'advertiser_id');
        return (body.aavid == null || String(body.aavid) === advertiser)
            && (!filter || materialFilter(body, 'advertiser_id') === advertiser);
    }

    const liveStartFields = ['StartTime', 'startTime', 'start_time', 'startDate'];
    const liveEndFields = ['EndTime', 'endTime', 'end_time', 'endDate'];
    const liveCostFields = ['stat_cost_for_overall_roi2', 'stat_cost_for_roi2',
        'approx_author_stat_cost_for_overall_roi2_fork', 'stat_cost'];
    let lastLivePerformanceCapture;
    const pendingLiveCaptures = new Set();

    function liveCapturePage() {
        const page = new URL(window.location.href);
        const path = page.pathname.replace(/\/$/, '');
        const accounts = page.searchParams.getAll('aavid');
        const plans = page.searchParams.getAll('adId');
        if (page.origin !== origin || !['/overall-prom/detail', '/uni-prom/detail'].includes(path)
            || accounts.length !== 1 || plans.length !== 1 || !/^\d+$/.test(accounts[0]) || !/^\d+$/.test(plans[0])) return null;
        return { account: accounts[0], planId: plans[0], path };
    }

    function isCurrentLiveCapture(scope) {
        const page = liveCapturePage();
        return Boolean(page && scope && page.account === scope.account && page.planId === scope.planId
            && (!scope.path || scope.path === page.path));
    }

    function livePerformanceTemplate(scope) {
        const capture = lastLivePerformanceCapture;
        if (capture && isCurrentLiveCapture(scope) && isCurrentLiveCapture(capture)) return capture;
    }

    function liveRequestCandidate(method, input) {
        if (String(method).toUpperCase() !== 'POST') return;
        try {
            const url = new URL(input, window.location.href);
            const sources = url.searchParams.getAll('reqFrom');
            if (url.origin !== origin || url.pathname !== paths.material
                || sources.length !== 1 || sources[0] !== 'compareTrend') return;
            const scope = liveCapturePage();
            if (!scope) return;
            for (const [key, value] of [['aavid', scope.account], ['adId', scope.planId]]) {
                const entries = url.searchParams.getAll(key);
                if (entries.length && (entries.length !== 1 || entries[0] !== value)) return;
            }
            return { ...scope, sequence: ++querySequence };
        } catch {}
    }

    function liveCalendarDay(value) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|[ T])/.test(value)) return '';
        const day = value.slice(0, 10);
        const parsed = new Date(day + 'T00:00:00Z');
        return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : '';
    }

    function liveMetricValue(metric, percentage = false) {
        if (typeof metric?.ValueStr !== 'string' && typeof metric?.ValueStr !== 'number') return;
        const display = String(metric.ValueStr).trim();
        const hasPercent = percentage && display.endsWith('%');
        const text = (hasPercent ? display.slice(0, -1) : display).replace(/,/g, '').trim();
        if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return;
        const number = Number(text) / (hasPercent ? 100 : 1);
        if (Number.isFinite(number) && (!percentage || number <= 1)) return number;
    }

    function liveHourlyMetrics(metrics) {
        const cost = liveCostFields.map((key) => liveMetricValue(metrics?.[key])).find((value) => value !== undefined);
        const gmv = liveMetricValue(metrics?.total_pay_order_gmv_include_coupon_for_roi2);
        const refundMetric = metrics?.total_refund_order_gmv_for_roi2_1h_rate;
        let refundRate1h = liveMetricValue(refundMetric, true);
        if (refundRate1h === undefined && gmv === 0 && /^(?:[-—]|)$/.test(String(refundMetric?.ValueStr ?? 'missing').trim())) {
            refundRate1h = 0;
        }
        if (cost !== undefined && gmv !== undefined && refundRate1h !== undefined) return { cost, gmv, refundRate1h };
    }

    function liveHourlyRows(result, date) {
        const response = result.response;
        const code = response?.code ?? response?.status_code ?? response?.BaseResp?.StatusCode ?? response?.data?.BaseResp?.StatusCode;
        const stats = response?.data?.StatsData;
        if (result.status !== 200 || (code != null && !['0', '200'].includes(String(code))) || !Array.isArray(stats?.Rows)) return;
        if (stats.TotalCount != null && Number(stats.TotalCount) !== stats.Rows.length) return;
        if (!stats.Rows.length) {
            const total = Array.isArray(stats.Totals) ? stats.Totals[0] : stats.Totals;
            const metrics = liveHourlyMetrics(total?.Metrics ?? total);
            if (metrics?.cost === 0 && metrics.gmv === 0) return [];
            return;
        }
        const rows = new Map();
        for (const row of stats.Rows) {
            const stamp = String(row?.Dimensions?.stat_time_hour?.ValueStr ?? '').trim();
            const match = stamp.match(/^(?:(\d{4}-\d{2}-\d{2})[ T])?([01]?\d|2[0-3])(?::00(?::00)?)?$/);
            const metrics = liveHourlyMetrics(row?.Metrics);
            if (!match || (match[1] && match[1] !== date) || !metrics) return;
            const time = match[2].padStart(2, '0') + ':00:00';
            if (rows.has(time)) return;
            rows.set(time, { date, time, ...metrics });
        }
        return [...rows.values()].sort((left, right) => left.time.localeCompare(right.time));
    }

    function beginLivePerformanceCapture(candidate, rawBody) {
        if (!isCurrentLiveCapture(candidate)) return;
        try {
            const body = JSON.parse(rawBody);
            const startKeys = liveStartFields.filter((key) => Object.hasOwn(body, key));
            const endKeys = liveEndFields.filter((key) => Object.hasOwn(body, key));
            const date = liveCalendarDay(body[startKeys[0]]);
            if (!date || !endKeys.length || [...startKeys, ...endKeys].some((key) => liveCalendarDay(body[key]) !== date)
                || (body.reqFrom != null && body.reqFrom !== 'compareTrend')
                || (body.aavid != null && String(body.aavid) !== candidate.account)
                || (body.adId != null && String(body.adId) !== candidate.planId)
                || (body.PageParams?.Offset != null && Number(body.PageParams.Offset) !== 0)) return;
            const now = Date.now();
            for (const pending of pendingLiveCaptures) {
                if (pending.expiresAt <= now) pendingLiveCaptures.delete(pending);
            }
            const capture = { ...candidate, body, startKeys, endKeys, date, expiresAt: now + replayTimeout };
            pendingLiveCaptures.add(capture);
            return capture;
        } catch {}
    }

    function rememberLivePerformance(capture, result, request) {
        pendingLiveCaptures.delete(capture);
        if (isCurrentLiveCapture(capture) && (lastLivePerformanceCapture?.sequence ?? 0) <= capture.sequence
            && liveHourlyRows(result, capture.date)) {
            lastLivePerformanceCapture = { ...capture, request };
        }
    }

    async function collectLivePerformance(scope, startDate, endDate, { onProgress, signal } = {}) {
        const capture = livePerformanceTemplate(scope);
        if (!capture) throw new Error('请先在当前直播计划详情页查询单日统计');
        if (liveCalendarDay(startDate) !== startDate || liveCalendarDay(endDate) !== endDate
            || !startDate || !endDate || startDate > endDate || endDate > today()) throw new Error('直播业绩日期无效');
        const dates = [];
        for (let date = startDate; date <= endDate; date = offsetDay(date, 1)) {
            if (dates.length === 32) throw new Error('一次最多采集 32 天直播业绩');
            dates.push(date);
        }
        let completed = 0;
        function verifyCapture() {
            if (signal?.aborted) throw new Error('已停止直播业绩采集');
            if (!isCurrentLiveCapture(capture)) throw new Error('千川直播计划已切换，请重新采集');
        }
        async function fetchDay(date) {
            const body = { ...capture.body };
            for (const key of capture.startKeys) body[key] = dateStart(date);
            for (const key of capture.endKeys) body[key] = dateEnd(date);
            const payload = JSON.stringify(body);
            verifyCapture();
            let result = await capture.request(payload, signal);
            verifyCapture();
            if (result.status === 0 || result.status >= 500) {
                result = await capture.request(payload, signal);
                verifyCapture();
            }
            const rows = liveHourlyRows(result, date);
            if (!rows) throw new Error(date + ' 未返回有效的直播小时明细（HTTP ' + (result.status || '无响应') + '）');
            completed++;
            onProgress?.({ completed, total: dates.length });
            return rows;
        }
        const rows = [];
        for (let offset = 0; offset < dates.length; offset += 2) {
            const batch = await Promise.allSettled(dates.slice(offset, offset + 2).map(fetchDay));
            const failure = batch.find((entry) => entry.status === 'rejected');
            if (failure) throw failure.reason;
            for (const entry of batch) rows.push(...entry.value);
        }
        return rows;
    }

    function readXhrResponse(xhr) {
        try {
            return xhr.responseType === 'json' ? xhr.response : JSON.parse(xhr.responseText);
        } catch {}
    }

    function readFetchResult(pending) {
        return pending.then(async (response) => {
            let json;
            try { json = await response.clone().json(); } catch {}
            return { status: response.status, response: json };
        }, () => ({ status: 0 }));
    }

    function detailQueryUrl(input, requestFrom) {
        const template = new URL(input);
        // Let the current page prepare the request with its own session parameters.
        const url = new URL(template.pathname, template.origin);
        for (const key of ['aavid', 'gfversion']) {
            if (template.searchParams.has(key)) url.searchParams.set(key, template.searchParams.get(key));
        }
        url.searchParams.set('reqFrom', requestFrom);
        return url.href;
    }

    const replayXhrs = new WeakSet();
    const replayFetches = new WeakSet();
    const observedXhrs = new WeakSet();
    let xhrCapture;

    function installXhrCapture() {
        const xhr = pageWindow.XMLHttpRequest.prototype;
        const open = xhr.open;
        const send = xhr.send;
        const setRequestHeader = xhr.setRequestHeader;
        if (xhrCapture && open === xhrCapture.open && send === xhrCapture.send
            && setRequestHeader === xhrCapture.setRequestHeader) return;
        const requests = new WeakMap();
        xhr.open = function (method, url, ...args) {
            const result = open.call(this, method, url, ...args);
            if (!replayXhrs.has(this)) {
                const live = liveRequestCandidate(method, url);
                const jobId = !live && replayTemplateJob(method, url);
                requests.set(this, { method, url, jobId, live, headers: jobId || live ? [] : null });
            }
            return result;
        };
        if (typeof setRequestHeader === 'function') {
            xhr.setRequestHeader = function (name, value) {
                const result = setRequestHeader.apply(this, arguments);
                const headers = requests.get(this)?.headers;
                if (headers && !/^cookie2?$/i.test(name)) headers.push([name, value]);
                return result;
            };
        }
        xhr.send = function (body) {
            const request = requests.get(this);
            if (!request || observedXhrs.has(this)) return send.apply(this, arguments);
            if (request.live) {
                const url = new URL(request.url, window.location.href).href;
                const withCredentials = this.withCredentials;
                const capture = beginLivePerformanceCapture(request.live, body);
                const onLoadEnd = () => {
                    observedXhrs.delete(this);
                    rememberLivePerformance(capture, { status: this.status, response: readXhrResponse(this) },
                        (nextBody, signal) => new Promise((resolve) => {
                            if (signal?.aborted) return resolve({ status: 0 });
                            const replay = new pageWindow.XMLHttpRequest();
                            replayXhrs.add(replay);
                            replay.open('POST', url, true);
                            replay.withCredentials = withCredentials;
                            replay.timeout = replayTimeout;
                            for (const [name, value] of request.headers) replay.setRequestHeader(name, value);
                            const abort = () => replay.abort();
                            signal?.addEventListener('abort', abort, { once: true });
                            replay.addEventListener('loadend', () => {
                                signal?.removeEventListener('abort', abort);
                                resolve({ status: replay.status, response: readXhrResponse(replay) });
                            }, { once: true });
                            replay.send(nextBody);
                        }));
                };
                observedXhrs.add(this);
                this.addEventListener('loadend', onLoadEnd, { once: true });
                try {
                    return send.apply(this, arguments);
                } catch (error) {
                    pendingLiveCaptures.delete(capture);
                    this.removeEventListener('loadend', onLoadEnd);
                    observedXhrs.delete(this);
                    throw error;
                }
            }
            const info = query(request.method, request.url, body);
            if (!info) return send.apply(this, arguments);
            if (request.jobId && isReplayTemplate(info, request.jobId)) {
                const withCredentials = this.withCredentials;
                const url = new URL(request.url, window.location.href).href;
                info.replay = (nextBody, requestFrom) => new Promise((resolve) => {
                    const replay = new pageWindow.XMLHttpRequest();
                    replayXhrs.add(replay);
                    replay.open('POST', requestFrom ? detailQueryUrl(url, requestFrom) : url, true);
                    replay.withCredentials = withCredentials;
                    replay.timeout = replayTimeout;
                    for (const [name, value] of request.headers) replay.setRequestHeader(name, value);
                    replay.addEventListener('loadend', () => resolve({ status: replay.status, response: readXhrResponse(replay) }), { once: true });
                    replay.send(nextBody);
                });
            }
            observedXhrs.add(this);
            const onLoadEnd = () => {
                observedXhrs.delete(this);
                record(info, this.status, readXhrResponse(this));
            };
            this.addEventListener('loadend', onLoadEnd, { once: true });
            try {
                return send.apply(this, arguments);
            } catch (error) {
                this.removeEventListener('loadend', onLoadEnd);
                observedXhrs.delete(this);
                pendingPlanRequests.delete(info);
                throw error;
            }
        };
        xhrCapture = { open: xhr.open, send: xhr.send, setRequestHeader: xhr.setRequestHeader };
    }

    function installCapture() {
        installXhrCapture();
        const fetch = pageWindow.fetch;
        if (typeof fetch !== 'function') return;
        pageWindow.fetch = function (input, options) {
            if (replayFetches.has(input)) return fetch.apply(this, arguments);
            const url = input?.url ?? input;
            const method = options?.method ?? input?.method;
            const live = liveRequestCandidate(method, url);
            const jobId = !live && replayTemplateJob(method, url);
            let snapshot;
            if (jobId || live) {
                try { snapshot = new pageWindow.Request(input?.clone?.() ?? input, options); } catch {}
            }
            const pending = fetch.apply(this, arguments);
            if (snapshot) {
                const receiver = this;
                const result = readFetchResult(pending);
                snapshot.clone().text().then(async (body) => {
                    if (live) {
                        const capture = beginLivePerformanceCapture(live, body);
                        rememberLivePerformance(capture, await result, (nextBody, signal) => {
                            const deadline = pageWindow.AbortSignal.timeout(replayTimeout);
                            const activeSignal = signal ? pageWindow.AbortSignal.any([deadline, signal]) : deadline;
                            return readFetchResult(fetch.call(receiver, snapshot.clone(), {
                                body: nextBody, signal: activeSignal, redirect: 'error'
                            }));
                        });
                        return;
                    }
                    if (readJob()?.id !== jobId) return;
                    const info = query(method, url, body);
                    if (!info) return;
                    if (isReplayTemplate(info, jobId)) {
                        info.replay = (nextBody, requestFrom) => {
                            const target = requestFrom
                                ? new pageWindow.Request(detailQueryUrl(snapshot.url, requestFrom), snapshot.clone())
                                : snapshot.clone();
                            const transport = requestFrom ? pageWindow.fetch : fetch;
                            if (requestFrom) replayFetches.add(target);
                            return readFetchResult(transport.call(receiver, target, {
                                body: nextBody, signal: pageWindow.AbortSignal.timeout(replayTimeout)
                            }));
                        };
                    }
                    const { status, response } = await result;
                    record(info, status, response);
                }).catch(() => {});
            } else if (!live) {
                const info = query(method, url, options?.body);
                if (info) readFetchResult(pending).then(({ status, response }) => record(info, status, response));
            }
            return pending;
        };
    }

    async function waitFor(job, read, label, timeout = 20000) {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if (readJob()?.id !== job.id) throw new Error('采集已停止');
            const result = read();
            if (result) return result;
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error(`等待${label}超时`);
    }

    function successfulPlanResponse(result) {
        return result.status === 200 && String(result.response?.status_code) === '0' && result.response.data;
    }

    function planResponseData(result) {
        const data = successfulPlanResponse(result);
        if (!data) {
            throw new Error(`千川查询失败（HTTP ${result.status || '无响应'}），请检查登录状态后重试`);
        }
        return data;
    }

    function matchesPlanRequest(entry, job, path, matches, after) {
        return entry.path === path && entry.jobId === job.id && entry.account === account()
            && entry.sequence > after && matches(entry.body);
    }

    function waitForPlanResponse(job, path, matches, after, label, timeout) {
        const relevant = (entry) => matchesPlanRequest(entry, job, path, matches, after);
        return waitFor(job, () => {
            if (path !== paths.planOptional) verifyProductSelfSelection();
            const completed = records.filter(relevant);
            const success = completed.findLast(successfulPlanResponse);
            if (success) return success;
            if (![...pendingPlanRequests].some(relevant)) return completed.findLast((entry) => entry.status !== 0);
        }, label, timeout);
    }

    function visible(element) {
        return element?.getClientRects().length > 0;
    }

    function find(selector, root = document) {
        return [...root.querySelectorAll(selector)].find(visible);
    }

    function exact(selector, label, root = document) {
        return [...root.querySelectorAll(selector)].find((element) => visible(element) && element.textContent.trim() === label);
    }

    function verifyShop(job, shop, expectedAccount) {
        const current = readJob();
        if (current?.id !== job.id) throw new Error('采集已停止');
        if (current.paused) throw new Error('采集已暂停');
        if (account() !== expectedAccount || currentShop() !== shop) throw new Error('千川账户已切换，请重新采集');
    }

    function currentShop() {
        return find('.qc-navigator-account .shop-name:not(.gray)')?.textContent.trim();
    }

    function livePerformanceDisplayed(element) {
        if (!element?.isConnected) return false;
        for (let node = element; node; node = node.parentElement) {
            const style = window.getComputedStyle(node);
            if (node.hidden || node.getAttribute('aria-hidden') === 'true' || style.display === 'none'
                || ['hidden', 'collapse'].includes(style.visibility) || Number.parseFloat(style.opacity) < 0.98) return false;
        }
        return true;
    }

    function livePerformanceShopName(shop, name) {
        return shops.includes(shop) && (name === shop || (shop === 'chikoku女鞋旗舰店' && name === `${shop}-6`));
    }

    function livePerformanceAccount(shop, requireUrl = false) {
        const header = find('.qc-navigator-account .account-info-box');
        const name = header && find('.shop-name:not(.gray)', header);
        const id = header && find('.shop-name.gray', header);
        if (!livePerformanceDisplayed(name) || !livePerformanceDisplayed(id)
            || !livePerformanceShopName(shop, name.textContent.trim())) return null;
        const advertiser = (id.getAttribute('title') || id.textContent).trim().replace(/^ID\s*[：:]\s*/i, '');
        const urlAccount = account();
        if (!/^\d+$/.test(advertiser) || ((urlAccount || requireUrl) && urlAccount !== advertiser)) return null;
        return advertiser;
    }

    function livePerformanceDetailScope(shop) {
        const url = new URL(window.location.href);
        if (url.origin !== origin || !['/overall-prom/detail', '/uni-prom/detail'].includes(url.pathname.replace(/\/$/, ''))) return null;
        const advertiser = livePerformanceAccount(shop, true);
        const planId = url.searchParams.get('adId');
        if (!advertiser || !/^\d+$/.test(planId || '')) return null;
        const titles = [...document.querySelectorAll('[class*="detailHeader-"] [class*="titleRow-"] [class^="title-"]')]
            .filter(element => visible(element) && livePerformanceDisplayed(element));
        if (titles.length !== 1 || !livePerformanceShopName(shop, titles[0].textContent.trim())) return null;
        return { account: advertiser, planId };
    }

    function livePerformanceTabs() {
        const candidates = [];
        for (const live of document.querySelectorAll('[role="tab"]')) {
            if (live.textContent.trim() !== '直播' || !visible(live) || !livePerformanceDisplayed(live)) continue;
            const tablist = live.closest('[role="tablist"]');
            if (!tablist) continue;
            const products = [...tablist.querySelectorAll('[role="tab"]')].filter(tab => tab.closest('[role="tablist"]') === tablist
                && tab.textContent.trim() === '商品' && visible(tab) && livePerformanceDisplayed(tab));
            const panelId = live.getAttribute('aria-controls') ?? (/^rc-tabs-.*-tab-/.test(live.id) ? live.id.replace('-tab-', '-panel-') : '');
            const panel = panelId && document.getElementById(panelId);
            if (products.length === 1 && panel?.getAttribute('role') === 'tabpanel') candidates.push({ live, product: products[0], panel });
        }
        return candidates.length === 1 ? candidates[0] : null;
    }

    function livePerformanceTabSelected(tab) {
        const selected = tab.getAttribute('aria-selected');
        if (selected !== null) return selected === 'true';
        return Boolean(tab.closest('.ant-tabs-tab-active, .rc-tabs-tab-active, .aurora-qc-tabs-tab-active'));
    }

    function livePerformanceTableScope({ panel }) {
        if (!livePerformanceDisplayed(panel)) return null;
        const headers = 'thead th, thead td, [role="columnheader"]';
        const liveColumns = ['抖音号', '被投抖音号'];
        const productColumns = ['商品', '商品信息', '商品名称', '商品ID', '商品名称/ID', '商品名称/商品ID'];
        const hasColumn = (root, names) => [...root.querySelectorAll(headers)].some(cell => visible(cell)
            && livePerformanceDisplayed(cell) && [cell, ...cell.querySelectorAll('span, div')].some(label => visible(label)
                && livePerformanceDisplayed(label) && names.includes(label.textContent.trim())));
        const bodies = [...document.querySelectorAll('table tbody')].filter(livePerformanceDisplayed);
        const inPanel = bodies.some(body => panel.contains(body));
        if (inPanel) return hasColumn(panel, liveColumns) && !hasColumn(panel, productColumns) ? panel : null;

        // Current Aurora tables may render outside an empty controlled panel, with split header and body tables.
        const scopes = new Set();
        const widgets = '.qc-table-inner-ui-table, .ovui-table__container, [class*="aurora-qc-table"], [class*="aurora-table"], .ant-table-wrapper, .ant-table-container, .table-container';
        for (const table of document.querySelectorAll('table')) {
            if (!visible(table) || !livePerformanceDisplayed(table) || !hasColumn(table, liveColumns)) continue;
            let scope = table;
            while (scope && scope !== document.body && !bodies.some(body => scope.contains(body))) {
                scope = scope.parentElement?.closest(widgets);
            }
            if (scope && scope !== document.body && !hasColumn(scope, productColumns)) scopes.add(scope);
        }
        return scopes.size === 1 ? scopes.values().next().value : null;
    }

    async function waitForLivePerformance(read, message, timeout = 12000) {
        const until = Date.now() + timeout;
        while (Date.now() < until) {
            const result = read();
            if (result) return result;
            await new Promise(resolve => setTimeout(resolve, 150));
        }
        throw new Error(message);
    }

    async function openLivePerformanceDetail(shop, isActive = () => true) {
        const onList = () => ['/overall-prom', '/uni-prom/overall'].includes(window.location.pathname.replace(/\/$/, ''));
        if (!onList()) throw new Error('请先打开千川「乘方」投放管理列表');
        const advertiser = await waitForLivePerformance(() => livePerformanceAccount(shop), `无法确认当前千川账户为 ${shop}`);
        let clickedLive = false;
        const title = await waitForLivePerformance(() => {
            if (!isActive()) throw new Error('采集已停止');
            if (!onList() || livePerformanceAccount(shop) !== advertiser) throw new Error('千川页面或账户已切换');
            const tabs = livePerformanceTabs();
            if (!tabs) return null;
            const liveSelected = livePerformanceTabSelected(tabs.live);
            const productSelected = livePerformanceTabSelected(tabs.product);
            if (!liveSelected && productSelected && !clickedLive && !tabs.live.disabled && tabs.live.getAttribute('aria-disabled') !== 'true') {
                clickedLive = true;
                tabs.live.click();
            }
            if (!liveSelected || productSelected) return null;
            const scope = livePerformanceTableScope(tabs);
            if (!scope) return null;
            const spinners = '.aurora-spin-spinning, .ant-spin-spinning, [class*="spin-spinning"]';
            if ([tabs.panel, scope].some(root => [...root.querySelectorAll(spinners)].some(livePerformanceDisplayed))) return null;
            const matches = [...scope.querySelectorAll('tbody tr')].filter(row => visible(row) && livePerformanceDisplayed(row))
                .map(row => ['.oc-promotion-live-adinfo-pointer', 'a, button, [role="button"], .aurora-qc-typography-content', 'span, div']
                    .map(selector => [...row.querySelectorAll(selector)].filter(element => visible(element) && livePerformanceDisplayed(element)
                        && livePerformanceShopName(shop, element.textContent.trim())))
                    .find(elements => elements.length)?.at(-1)).filter(Boolean);
            if (matches.length > 1) throw new Error(`直播计划列表中存在多个 ${shop}，请手动打开对应详情`);
            return matches[0];
        }, `未确认「直播」列表中 ${shop} 的投放计划`);
        if (isActive()) title.click();
    }

    async function triggerLivePerformanceTemplate(preferredDay, verify, hasRequest) {
        const findShortcut = () => {
            const panels = '.ovui-range-picker__popper--show, .aurora-qc-picker-dropdown';
            for (const panel of document.querySelectorAll(panels)) {
                if (!visible(panel) || !livePerformanceDisplayed(panel)) continue;
                const selector = '.oc-range-picker-shortcut .ovui-shortcut, button, [role="button"], span, div';
                const choices = [...panel.querySelectorAll(selector)].filter(element => ['昨天', '今天'].includes(element.textContent.trim())
                    && visible(element) && livePerformanceDisplayed(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true');
                const day = choices.some(element => element.textContent.trim() === preferredDay) ? preferredDay : '昨天';
                const matches = choices.filter(element => element.textContent.trim() === day);
                const shortcut = matches.find(element => element.matches('.ovui-shortcut, button, [role="button"]')) ?? matches.at(-1);
                if (shortcut) return shortcut;
            }
            return null;
        };
        if (!findShortcut()) {
            const control = await waitForLivePerformance(() => {
                verify();
                if (hasRequest()) return true;
                return [...document.querySelectorAll('.aurora-qc-picker-range input[date-range="start"], input[placeholder="请选择开始日期"]')]
                    .find(input => visible(input) && livePerformanceDisplayed(input) && !input.disabled)
                    ?? [...document.querySelectorAll('#app-container .oc-promotion-tool-bar .oc-space.oc-space-horizontal')]
                        .find(element => visible(element) && livePerformanceDisplayed(element) && /\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(element.textContent));
            }, '未找到直播计划的日期控件');
            verify();
            if (control === true || hasRequest()) return;
            control.click();
        }
        const shortcut = await waitForLivePerformance(() => {
            verify();
            return hasRequest() || findShortcut();
        }, '千川日期控件未显示单日快捷项');
        verify();
        if (shortcut !== true && !hasRequest()) shortcut.click();
    }

    async function ensureLivePerformanceTemplate(job, shop, scope) {
        const started = Date.now();
        const maxRetries = 3;
        const verify = () => {
            if (readJob()?.id !== job.id) throw new Error('采集已停止');
            const current = livePerformanceDetailScope(shop);
            if (current?.account !== scope.account || current?.planId !== scope.planId) throw new Error('千川直播计划已切换');
        };
        const pendingRequest = () => [...pendingLiveCaptures].find(request =>
            request.expiresAt > started && request.account === scope.account && request.planId === scope.planId && isCurrentLiveCapture(request));
        const hasRequest = () => Boolean(livePerformanceTemplate(scope) || pendingRequest());

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            verify();
            if (livePerformanceTemplate(scope)) return;
            if (!pendingRequest()) {
                if (attempt) showStatus(`${shop} 直播小时统计请求重试 ${attempt}/${maxRetries}`);
                installXhrCapture();
                // 部分日期控件在重复选择同一天时不会刷新趋势。
                await triggerLivePerformanceTemplate(attempt % 2 ? '今天' : '昨天', verify, hasRequest);
            }
            const deadline = Date.now() + 3000;
            for (;;) {
                verify();
                if (livePerformanceTemplate(scope)) return;
                const pending = pendingRequest();
                const now = Date.now();
                if (pending && now >= pending.expiresAt) throw new Error('等待直播小时统计响应超时');
                if (!pending && now >= deadline) break;
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }
        throw new Error(`等待直播小时统计请求超时，已重试 ${maxRetries} 次`);
    }

    function collectionPhase(job) {
        return job.phase ?? job.type;
    }

    async function switchShop(job, shop) {
        const previousAccount = job.type === 'products' ? null : account();
        const menu = await waitFor(job, () => find('.qc-navigator-account [data-auto-id="popover-hover-slot"]'), '千川账户菜单');
        menu.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
        const switchButton = await waitFor(job, () => exact('.checkout-account', '切换'), '切换账户按钮');
        switchButton.click();
        const target = await waitFor(job, () => exact('.qc-ui-navigator-account-item .account-name', shop), shop);
        target.click();
        await waitFor(job, () => {
            const selected = job.type === 'performance' ? livePerformanceAccount(shop.replace(/-6$/, '')) : account();
            return currentShop() === shop && selected && selected !== previousAccount;
        }, shop, 30000);
    }

    function parseCount(value, label) {
        const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
        if (!Number.isSafeInteger(number) || number < 0) throw new Error(`千川未返回有效的${label}`);
        return number;
    }

    const dailyMetricKeys = new Set([
        'stat_cost_for_roi2', 'statCostForRoi2',
        'total_pay_order_gmv_for_roi2', 'totalPayOrderGmvForRoi2',
        'product_show_count_for_roi2', 'productShowCountForRoi2',
        'product_click_count_for_roi2', 'productClickCountForRoi2',
        'product_click_rate_for_roi2', 'productClickRateForRoi2',
        'product_ctr_for_roi2', 'productCtrForRoi2'
    ]);

    function trendMetrics(metrics) {
        return businessData(Object.fromEntries(
            Object.entries(metrics ?? {}).filter(([key]) => dailyMetricKeys.has(key))
        ));
    }

    function dailyTrendDates(job) {
        const { startDate, endDate } = jobRange(job);
        if (startDate === endDate) return [];
        return [-2, -1, 0].map((offset) => offsetDay(job.date, offset))
            .filter((date) => date >= startDate && date <= endDate);
    }

    class MaterialAccessError extends Error {}

    async function collectDailyMetrics(job, shop, expectedAccount, collectDay) {
        const days = [];
        for (const [index, date] of dailyTrendDates(job).entries()) {
            if (index) await new Promise((resolve) => setTimeout(resolve, pageBatchDelay));
            verifyShop(job, shop, expectedAccount);
            try {
                const items = await collectDay(date);
                verifyShop(job, shop, expectedAccount);
                days.push({ date, items });
            } catch (error) {
                // Keep the main archive when an individual trend date is unavailable.
                if (error instanceof MaterialAccessError) throw error;
                verifyShop(job, shop, expectedAccount);
            }
        }
        return days;
    }

    async function collectMaterials(job, shop, expectedAccount) {
        const { startDate: fromDate, endDate: toDate } = jobRange(job);
        const concurrency = Math.max(1, Math.min(10, Number(job.concurrency) || 1));
        const tab = await waitFor(job, () => exact('[role=tab]', '视频素材'), '视频素材标签');
        if (tab.getAttribute('aria-selected') !== 'true') tab.click();
        const radio = await waitFor(job, () => exact('label', '推商品'), '推商品筛选');

        const findTemplate = () => records.findLast((entry) => entry.replay
            && entry.jobId === job.id && entry.account === expectedAccount
            && entry.status === 200 && String(entry.response?.status_code) === '0');

        let template = findTemplate();
        if (!template) {
            if (!radio.querySelector('input')?.checked) {
                radio.click();
            } else {
                await new Promise((resolve) => setTimeout(resolve, 1200));
                template = findTemplate();
                if (!template) {
                    const liveRadio = exact('label', '推直播间');
                    if (liveRadio) {
                        liveRadio.click();
                        await new Promise((resolve) => setTimeout(resolve, 250));
                        radio.click();
                    }
                }
            }
            if (!template) template = await waitFor(job, findTemplate, '当前店铺的素材请求模板');
        }

        verifyShop(job, shop, expectedAccount);
        showStatus(`${shop} 采集 ${fromDate} 至 ${toDate} 的素材（并发 ${concurrency}）`);
        const baseRequest = {
            ...template.body,
            StartTime: dateStart(fromDate),
            EndTime: dateEnd(toDate),
            PageParams: { ...template.body.PageParams, Offset: 0, Limit: materialPageSize },
            OrderBy: [{ Field: 'stat_cost_for_roi2', Type: 2 }]
        };

        async function fetchMaterialPage(request, offset) {
            verifyShop(job, shop, expectedAccount);
            const payload = { ...request, PageParams: { ...request.PageParams, Offset: offset } };
            const { status, response } = await template.replay(JSON.stringify(payload));
            verifyShop(job, shop, expectedAccount);
            const code = String(response?.status_code);
            if (status === 401 || status === 403 || (status === 200 && (code === '401' || code === '403'))) {
                const reason = status === 200 ? `千川错误码 ${code}` : `HTTP ${status}`;
                throw new MaterialAccessError(`请检查千川登录状态及账户权限（${reason}）`);
            }
            if (status !== 200) throw new Error(`素材请求失败（HTTP ${status || '无响应'}）`);
            if (code !== '0') {
                throw new Error(/^-?\d+$/.test(code) ? `素材请求失败（千川错误码 ${code}）` : '千川未返回有效素材数据');
            }
            const data = response.data;
            const stats = data?.StatsData;
            if (Array.isArray(stats?.Rows) && stats.Rows.some(row => {
                const owner = row?.Dimensions?.advertiser_id?.Value;
                return owner != null && String(owner) !== expectedAccount;
            })) throw new MaterialAccessError('素材所属账户不一致，请重新采集');
            for (const meta of [stats, stats?.PageParams, stats?.pagination, data?.PageParams, data?.pagination]) {
                if (!meta) continue;
                const start = meta.Offset ?? meta.offset;
                const limit = meta.Limit ?? meta.limit ?? meta.PageSize ?? meta.pageSize;
                const page = meta.Page ?? meta.page;
                if ((start != null && parseCount(start, '素材分页偏移量') !== offset)
                    || (limit != null && parseCount(limit, '素材分页条数') !== materialPageSize)
                    || (page != null && parseCount(page, '素材分页页码') !== offset / materialPageSize + 1)) {
                    throw new Error('素材分页与请求不一致');
                }
            }
            return stats;
        }

        function hasMaterialId(row) {
            const id = row?.Dimensions?.material_id?.Value;
            return typeof id === 'string' && id.trim() !== '';
        }

        function sameMaterialData(left, right) {
            if (left === right) return true;
            if (!left || !right || typeof left !== 'object' || typeof right !== 'object'
                || Array.isArray(left) !== Array.isArray(right)) return false;
            const keys = Object.keys(left);
            return keys.length === Object.keys(right).length
                && keys.every(key => Object.hasOwn(right, key) && sameMaterialData(left[key], right[key]));
        }

        async function fetchMaterialRange(request, onProgress, { parallelism = concurrency, daily = false } = {}) {
            const firstStats = await fetchMaterialPage(request, 0);
            const total = firstStats?.TotalCount;
            const totals = firstStats?.Totals;
            const count = parseCount(total, '素材总数');
            const rows = [];
            const pages = [];
            function append(stats) {
                const items = stats?.Rows ?? (count === 0 ? [] : null);
                if (!Array.isArray(items) || items.length !== Math.min(materialPageSize, count - rows.length)
                    || (stats?.TotalCount != null && parseCount(stats.TotalCount, '素材总数') !== count)) {
                    throw new Error('素材分页不完整');
                }
                if (daily && items.length && !items.some(hasMaterialId)) throw new Error('素材分页缺少有效素材 ID');
                // 同一个素材可能有多条记录，只有整页相同才能判为重复。
                if (pages.some(page => sameMaterialData(page, items))) throw new Error('素材分页重复');
                pages.push(items);
                rows.push(...items);
            }
            append(firstStats);
            onProgress(rows.length, count);
            while (rows.length < count) {
                const size = Math.min(parallelism, Math.ceil((count - rows.length) / materialPageSize));
                const batchStats = await Promise.allSettled(Array.from({ length: size }, (_, index) =>
                    fetchMaterialPage(request, rows.length + index * materialPageSize)));
                const denied = batchStats.find(result => result.reason instanceof MaterialAccessError);
                if (denied) throw denied.reason;
                for (const result of batchStats) {
                    if (result.status === 'rejected') throw result.reason;
                    append(result.value);
                }
                onProgress(rows.length, count);
                if (rows.length < count) await new Promise((resolve) => setTimeout(resolve, pageBatchDelay));
            }
            return { rows, total, totals };
        }

        const materialRange = await fetchMaterialRange(baseRequest, (size, count) => showStatus(`${shop} 素材 ${size}/${count}`));
        const { rows } = materialRange;
        if (job.type === 'batch' && rows.length) {
            await collectMaterialAssociations(job, shop, expectedAccount, fromDate, toDate, rows, template, concurrency);
        }
        const requestedMetrics = Array.isArray(baseRequest.Metrics)
            ? baseRequest.Metrics.filter((metric) => dailyMetricKeys.has(metric)) : [];
        async function dailyMaterialRange(date) {
            const request = {
                ...baseRequest, StartTime: dateStart(date), EndTime: dateEnd(date),
                ...(requestedMetrics.includes('stat_cost_for_roi2') ? { Metrics: requestedMetrics } : {})
            };
            const progress = (size, count) => showStatus(`${shop} 素材 ${rows.length}/${materialRange.total} 采集 ${date} 单日指标 ${size}/${count}`);
            const attempts = [concurrency, Math.min(3, concurrency), 1];
            for (const [index, parallelism] of attempts.entries()) {
                if (index) {
                    showStatus(`${shop} 素材 ${date} 单日指标重试 ${index}/2 并发上限 ${parallelism}`);
                    await new Promise(resolve => setTimeout(resolve, 600 * index));
                }
                try {
                    return await fetchMaterialRange(request, progress, { parallelism, daily: true });
                } catch (error) {
                    verifyShop(job, shop, expectedAccount);
                    if (error instanceof MaterialAccessError) throw error;
                    if (index === attempts.length - 1) {
                        const warning = `${shop} ${date} 单日素材缺失 ${error.message}`;
                        job.errors.push(warning);
                        showStatus(warning, true);
                        throw error;
                    }
                }
            }
        }
        const dailyMetrics = rows.length ? await collectDailyMetrics(job, shop, expectedAccount, async (date) => {
            const { rows: dailyRows } = await dailyMaterialRange(date);
            return dailyRows.filter(hasMaterialId).map((row) => ({
                id: row.Dimensions.material_id.Value, metrics: trendMetrics(row.Metrics)
            }));
        }) : [];
        const audienceArchive = await collectMaterialAudience(job, shop, expectedAccount, baseRequest, rows, template, concurrency);
        return {
            startDate: fromDate, endDate: toDate, ...materialRange,
            ...(dailyMetrics.length ? { dailyMetrics } : {}),
            ...audienceArchive
        };
    }

    function topMaterialRows(rows) {
        const spend = (row) => Number(row?.Metrics?.stat_cost_for_roi2?.Value) || 0;
        const ranked = rows.filter((row) => {
            const id = row?.Dimensions?.material_id?.Value;
            return typeof id === 'string' && /^\d+$/.test(id);
        }).sort((a, b) => spend(b) - spend(a));
        const unique = new Map();
        for (const row of ranked) {
            const id = row.Dimensions.material_id.Value;
            if (!unique.has(id)) unique.set(id, row);
            if (unique.size === materialDetailLimit) break;
        }
        return [...unique.values()];
    }

    const audienceGroupDimension = 'user_group_label_name';
    const audienceGroupNames = new Set([
        'genz', 'z世代', '小镇青年', '新锐白领', '都市蓝领', '资深中产', '小镇中老年', '都市银发', '精致妈妈'
    ]);
    const audienceDimensions = [audienceGroupDimension, 'age', 'gender', 'province_name', 'city_name'];
    const audienceExposureMetric = 'product_show_count_for_audience';
    const audienceMetrics = [
        audienceExposureMetric,
        'total_pay_order_gmv_include_coupon_for_roi2',
        'product_click_count_for_audience'
    ];
    const audienceModuleId = '7405153070042087450';
    const audienceLookbackDays = 7;
    const audiencePageLimit = 1000;
    const audienceAccountMismatch = new Error('素材人群所属账户不一致，请重新采集');

    function selectedAudienceDimensions(job) {
        return job.audienceScope === 'groups' ? [audienceGroupDimension] : audienceDimensions;
    }

    function audienceDisplay(value, fallback) {
        return businessData(typeof value === 'string' && value.trim() ? value : String(fallback)).replace(/\u00b7/g, ' ');
    }

    function audienceValue(metric) {
        if (!Number.isFinite(metric?.Value)) return null;
        return { value: metric.Value, displayValue: audienceDisplay(metric.ValueStr, metric.Value) };
    }

    function appendAudiencePage(data, report, keys, expectedAccount) {
        const { dimension, metric } = report;
        const stats = data.StatsData;
        const rows = stats?.Rows ?? [];
        if (!Array.isArray(rows)) throw new Error('素材人群分类不完整');
        for (const row of rows) {
            const owner = row?.Dimensions?.advertiser_id?.Value;
            if (owner != null && String(owner) !== expectedAccount) throw audienceAccountMismatch;
        }
        const totalCount = parseCount(stats?.TotalCount ?? report.totalCount, '人群分类总数');
        const offset = report.rows.length;
        if (!offset) {
            report.totalCount = totalCount;
            report.total = audienceValue(statSummary(stats)[metric]);
        }
        if (totalCount !== report.totalCount || (totalCount && !rows.length)
            || offset + rows.length > totalCount) throw new Error('素材人群分类不完整');
        for (const meta of [stats, stats.PageParams, stats.pagination, data.PageParams, data.pagination]) {
            const actual = meta?.Offset ?? meta?.offset;
            if (actual != null && parseCount(actual, '人群分页偏移量') !== offset) throw new Error('素材人群分页不一致');
        }
        for (const row of rows) {
            const category = row?.Dimensions?.[dimension];
            const value = audienceValue(row?.Metrics?.[metric]);
            if ((typeof category?.Value !== 'string' && !Number.isFinite(category?.Value)) || !value) {
                throw new Error('素材人群数据不完整');
            }
            const key = businessData(String(category.Value));
            if (keys.has(key)) throw new Error('素材人群分类重复');
            keys.add(key);
            report.rows.push({ key, label: audienceDisplay(category.ValueStr, key), ...value });
        }
    }

    async function collectMaterialAudience(job, shop, expectedAccount, baseRequest, rows, template, concurrency) {
        const materialIds = topMaterialRows(rows).map((row) => row.Dimensions.material_id.Value);
        if (!materialIds.length) return {};
        const [app, pageId] = typeof baseRequest.refer === 'string' ? baseRequest.refer.split(',') : [];
        const refer = app && pageId ? `${app},${pageId},${audienceModuleId}` : '';
        const nextStart = Array.from({ length: Math.trunc(concurrency) }, () => 0);
        const reports = new Map();
        const queryKey = ({ item, metric, dimension, startTime, endTime }) =>
            JSON.stringify([item.id, metric, dimension, startTime, endTime]);

        async function fetchReport({ item, dimension, metric, startTime, endTime }, waitForSlot) {
            const payload = {
                StartTime: startTime,
                EndTime: endTime,
                refer,
                DataSetKey: 'roi2_video_material_analysis_crow',
                Dimensions: [dimension],
                Metrics: [metric],
                Filters: {
                    ConditionRelationshipType: 1,
                    Conditions: [
                        { Field: 'advertiser_id', Operator: 7, Values: [expectedAccount] },
                        { Field: 'marketing_goal', Operator: 7, Values: ['1'] },
                        { Field: 'material_id', Operator: 7, Values: [item.id] },
                        { Field: 'material_type', Operator: 7, Values: ['3'] }
                    ]
                },
                OrderBy: [{ Field: metric, Type: 2 }],
                reqFrom: dimension
            };
            const report = { dimension, metric, rows: [] };
            const keys = new Set();
            for (let page = 0; page < audiencePageLimit; page++) {
                if (page) {
                    await waitForSlot();
                    payload.PageParams = { Offset: report.rows.length, Limit: payload.PageParams?.Limit ?? report.rows.length };
                }
                const result = await template.replay(JSON.stringify(payload), dimension);
                verifyShop(job, shop, expectedAccount);
                const data = planResponseData(result);
                appendAudiencePage(data, report, keys, expectedAccount);
                if (report.rows.length === report.totalCount) return report;
            }
            throw new Error('素材人群分类分页超限');
        }

        async function collectReports(queries, { probe = false, completed = 0 } = {}) {
            const workers = Math.min(nextStart.length, queries.length);
            const total = completed + queries.length;
            let next = 0;
            let done = completed;
            let failed = 0;
            let found = false;
            let progressTimer = null;
            let stopError;

            function showProgress() {
                const failures = failed ? ` 失败 ${failed}` : '';
                showStatus(`${shop} 素材人群 ${done}/${total} 并发上限 ${workers}${failures}`);
            }

            function queueProgress() {
                if (probe || progressTimer !== null || done === total) return;
                progressTimer = setTimeout(() => {
                    progressTimer = null;
                    if (stopError) return;
                    try {
                        verifyShop(job, shop, expectedAccount);
                        showProgress();
                    } catch (error) {
                        stopError ??= error;
                    }
                }, 120);
            }

            async function collectWorker(_, lane) {
                async function waitForSlot() {
                    const delay = nextStart[lane] - Date.now();
                    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
                    if (stopError) throw stopError;
                    verifyShop(job, shop, expectedAccount);
                    nextStart[lane] = Date.now() + pageBatchDelay;
                }
                try {
                    while (!stopError && !found && next < queries.length) {
                        await waitForSlot();
                        if (stopError || found || next >= queries.length) return;
                        const query = queries[next++];
                        let report;
                        try {
                            report = await fetchReport(query, waitForSlot);
                        } catch (error) {
                            if (error === audienceAccountMismatch) throw error;
                            failed++;
                        }
                        if (stopError) return;
                        verifyShop(job, shop, expectedAccount);
                        if (report) {
                            reports.set(queryKey(query), report);
                            if (probe && report.rows.some(({ key, label, value }) => value > 0 && (
                                audienceGroupNames.has(label.trim().toLowerCase()) || audienceGroupNames.has(key.trim().toLowerCase())
                            ))) found = true;
                        }
                        done++;
                        queueProgress();
                    }
                } catch (error) {
                    stopError ??= error;
                }
            }

            verifyShop(job, shop, expectedAccount);
            if (!probe) showProgress();
            try {
                await Promise.all(Array.from({ length: workers }, collectWorker));
            } finally {
                if (progressTimer !== null) clearTimeout(progressTimer);
            }
            if (stopError) throw stopError;
            if (!probe) showProgress();
            return { found, failed };
        }

        let audienceTrendEndDate;
        for (let offset = 1; offset <= audienceLookbackDays; offset++) {
            const date = offsetDay(job.date, -offset);
            showStatus(`${shop} 核对 ${date} 的人群明细`);
            const probes = materialIds.map((id) => ({
                item: { id }, dimension: audienceGroupDimension, metric: audienceExposureMetric,
                startTime: dateStart(date), endTime: dateEnd(date)
            }));
            const { found, failed } = await collectReports(probes, { probe: true });
            if (found) {
                audienceTrendEndDate = date;
                break;
            }
            if (failed === probes.length) break;
        }

        const dailyDates = audienceTrendEndDate ? [-2, -1, 0].map((offset) => offsetDay(audienceTrendEndDate, offset)) : [];
        const periods = [null, ...dailyDates].map((date) => ({
            date,
            items: materialIds.map((id) => ({ id, reports: [] }))
        }));
        const dimensions = selectedAudienceDimensions(job);
        const queries = periods.flatMap(({ date, items }) => {
            const startTime = date ? dateStart(date) : baseRequest.StartTime;
            const endTime = date ? dateEnd(date) : baseRequest.EndTime;
            return items.flatMap((item) => audienceMetrics.flatMap((metric) =>
                dimensions.map((dimension) => ({ item, metric, dimension, startTime, endTime }))));
        });
        const distinct = new Map(queries.map((query) => [queryKey(query), query]));
        const pending = [...distinct].filter(([key]) => !reports.has(key)).map(([, query]) => query);
        await collectReports(pending, { completed: distinct.size - pending.length });
        for (const query of queries) {
            const report = reports.get(queryKey(query));
            if (report) query.item.reports.push(report);
        }
        const [{ items: audience }, ...dailyAudience] = periods;
        return { audience, ...(audienceTrendEndDate ? { audienceTrendEndDate, dailyAudience } : {}) };
    }

    const assocMetrics = [
        'stat_cost_for_roi2', 'total_pay_order_gmv_for_roi2', 'total_prepay_and_pay_order_roi2',
        'total_cost_per_pay_order_for_roi2', 'total_prepay_and_pay_settle_roi2_1h',
        'total_order_settle_amount_for_roi2_1h', 'total_order_settle_count_for_roi2_1h',
        'total_cost_per_pay_order_settle_for_roi2_1h', 'total_refund_order_gmv_for_roi2_1h_rate',
        'stat_cost_for_overall_roi2', 'total_prepay_and_pay_settle_overall_roi2_1h',
        'total_cost_per_pay_order_settle_for_overall_roi2_1h', 'shop_estimated_comission_cost'
    ];

    async function collectMaterialAssociations(job, shop, expectedAccount, fromDate, toDate, rows, template, concurrency) {
        const candidates = topMaterialRows(rows.filter((row) => Number(row?.Metrics?.material_related_product_cnt?.Value) > 0));
        if (!candidates.length) return;
        const key = archiveKey('associations', shop, job.date);
        const existing = GM_getValue(key, null);
        const merged = new Map((existing?.items ?? []).map((item) => [`${item.id}|${item.startDate}|${item.endDate}`, item]));
        const collectedAt = new Date().toISOString();
        let done = 0;
        for (let i = 0; i < candidates.length; i += concurrency) {
            verifyShop(job, shop, expectedAccount);
            const batch = candidates.slice(i, i + concurrency);
            showStatus(`${shop} 获取关联商品 ${done}/${candidates.length}`);
            const results = await Promise.all(batch.map(async (row) => {
                const id = String(row.Dimensions.material_id.Value);
                const name = String(row.Dimensions.material_name_v2?.Value || id);
                const payload = {
                    StartTime: dateStart(fromDate),
                    EndTime: dateEnd(toDate),
                    refer: template.body.refer || '',
                    DataSetKey: 'roi2_product_analysis',
                    Metrics: assocMetrics,
                    Dimensions: ['qianchuan_product_id', 'qianchuan_product_name', 'qianchuan_product_image'],
                    Filters: {
                        ConditionRelationshipType: 1,
                        Conditions: [
                            { Field: 'advertiser_id', Operator: 7, Values: [expectedAccount] },
                            { Field: 'marketing_goal', Operator: 7, Values: ['1'] },
                            { Field: 'adlab_mode_fork', Operator: 7, Values: ['1'] },
                            { Field: 'material_type', Operator: 7, Values: ['3'] },
                            { Field: 'material_id', Operator: 7, Values: [id] }
                        ]
                    },
                    OrderBy: [{ Field: 'stat_cost_for_roi2', Type: 2 }],
                    PageParams: { Offset: '0', Limit: '50' },
                    reqFrom: 'roi2-material-analysis-associated-product'
                };
                try {
                    const { status, response } = await template.replay(JSON.stringify(payload));
                    if (status !== 200 || String(response?.status_code) !== '0') return null;
                    const stats = response.data?.StatsData;
                    const total = Number(stats?.TotalCount || 0);
                    const associatedProducts = (stats?.Rows || []).map((r) => statRow(r, 'qianchuan_product_id', 'qianchuan_product_name'));
                    return {
                        id, startDate: fromDate, endDate: toDate, name,
                        associatedProducts, total, captured: associatedProducts.length,
                        complete: associatedProducts.length >= total, summary: statSummary(stats), collectedAt
                    };
                } catch {
                    return null;
                }
            }));
            verifyShop(job, shop, expectedAccount);
            for (const item of results) {
                if (item) merged.set(`${item.id}|${item.startDate}|${item.endDate}`, item);
            }
            done += batch.length;
            if (i + concurrency < candidates.length) await new Promise((resolve) => setTimeout(resolve, pageBatchDelay));
        }
        const items = [...merged.values()];
        if (items.length) GM_setValue(key, { collectedAt, items });
    }

    function jobRange(job) {
        const startDate = job.startDate || job.date;
        const endDate = job.endDate || job.date;
        return { startDate, endDate };
    }

    function planFilter(params, job, keyword) {
        const filter = params?.AdFilter;
        const period = filter?.DataTimeRange ?? filter;
        const { startDate, endDate } = jobRange(job);
        return params?.SearchFilter?.Type === 4 && params.SearchFilter.Keyword === keyword
            && filter?.MarGoal === 1 && Number(filter.UniPromShopFilter?.UniPromShopView) === 1
            && period?.StartTime === dateStart(startDate) && period?.EndTime === dateEnd(endDate);
    }

    function firstPlanPage(body, job, keyword) {
        return planFilter(body.Params, job, keyword) && Number(body.Params?.PageParams?.Page) === 1;
    }

    const planSearchWrap = '.aurora-qc-promotion-more-filter-select-input-wrap';
    const planSearchType = `${planSearchWrap} .aurora-qc-select-content`;
    const douyinSearchField = `${planSearchWrap} input[placeholder="输入抖音号名称/ID后回车搜索"]`;
    const selfSelectionChanged = new Error('商品自选状态反复变化，请确认千川页面后重试');

    function productSelfSelectionRadio() {
        return exact('label', '商品自选')?.querySelector('input[type="radio"]');
    }

    function verifyProductSelfSelection() {
        if (!productSelfSelectionRadio()?.checked) throw selfSelectionChanged;
    }

    async function ensureProductSelfSelection(job) {
        let after = 0;
        let nextAttempt = 0;
        await waitFor(job, () => {
            const radio = productSelfSelectionRadio();
            if (!radio) return;
            if (radio.checked) return find(planSearchType) || find(douyinSearchField);
            if (!radio.disabled && Date.now() >= nextAttempt) {
                after = querySequence;
                nextAttempt = Date.now() + 500;
                radio.click();
            }
        }, '商品自选选中及计划搜索栏');
        return after;
    }

    async function submitPlanSearch(job, input, keyword) {
        verifyProductSelfSelection();
        const valueSetter = Object.getOwnPropertyDescriptor(pageWindow.HTMLInputElement?.prototype || {}, 'value')?.set;
        if (valueSetter) valueSetter.call(input, keyword);
        else input.value = keyword;
        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (readJob()?.id !== job.id) throw new Error('采集已停止');
        verifyProductSelfSelection();
        installXhrCapture();
        const searchIcon = find(`${planSearchWrap} .aurora-qc-promotion-more-filter-search-icon`);
        if (searchIcon) searchIcon.click();
        else input.dispatchEvent(new KeyboardEvent('keydown', {
            bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13
        }));
    }

    async function searchPlansByDouyin(job, keyword) {
        const searchInput = () => {
            verifyProductSelfSelection();
            return find(douyinSearchField);
        };
        const douyinOption = () => {
            verifyProductSelfSelection();
            return exact('.aurora-qc-select-item-option', '抖音号');
        };
        let input = searchInput();
        for (let attempt = 0; !input && attempt < 2; attempt++) {
            let option = douyinOption();
            if (!option) {
                const select = await waitFor(job, () => {
                    verifyProductSelfSelection();
                    return find(planSearchType);
                }, '计划搜索类型');
                select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
                select.click();
                option = await waitFor(job, douyinOption, '抖音号搜索选项');
            }
            option.click();
            input = await waitFor(job, searchInput, '抖音号搜索框', attempt === 0 ? 1500 : 20000).catch((error) => {
                if (attempt !== 0 || error.message !== '等待抖音号搜索框超时') throw error;
                return null;
            });
        }
        if (input.value === keyword) {
            const clear = find(`${planSearchWrap} button.aurora-qc-input-clear-icon:not(.aurora-qc-input-clear-icon-hidden)`);
            if (clear) clear.click();
            else await submitPlanSearch(job, input, '');
            input = await waitFor(job, () => {
                const field = searchInput();
                return field && field.value !== keyword && field;
            }, '重置抖音号搜索框');
        }
        await submitPlanSearch(job, input, keyword);
    }

    function visiblePlanTotal(keyword, firstPage) {
        const rows = firstPage.adInfos;
        if (find(douyinSearchField)?.value !== keyword || !Array.isArray(rows) || !rows.length) return;
        if (!rows.every((row) => typeof row?.id === 'string' && /^\d+$/.test(row.id)
            && visible(document.getElementById(`ad-name-${row.id}`)))) return;
        const label = find('li.aurora-qc-pagination-total-text')?.textContent.trim();
        const total = label?.match(/^共\s*([\d,]+)\s*条记录$/)?.[1].replaceAll(',', '');
        if (total && Number(total) >= rows.length) return total;
    }

    async function prepareProductQuery(job, shop, expectedAccount, keyword) {
        await waitFor(job, () => find('[role=tab][id$="-tab-plan"][aria-selected="true"]'), '计划视图');
        installXhrCapture();
        const summaryFilter = (body) => planFilter(body, job, keyword);
        const pageFilter = (body) => firstPlanPage(body, job, keyword);
        let after = 0;
        const started = (path, matches) => {
            const relevant = (entry) => matchesPlanRequest(entry, job, path, matches, after);
            return [...pendingPlanRequests].some(relevant) || records.some((entry) => entry.status !== 0 && relevant(entry));
        };
        for (let attempt = 0; attempt < 3; attempt++) {
            showStatus(`${shop} 确认商品自选`);
            after = Math.max(after, await ensureProductSelfSelection(job));
            verifyShop(job, shop, expectedAccount);
            showStatus(`${shop} 按抖音号查询计划`);
            try {
                const observed = await waitFor(job, () => {
                    verifyProductSelfSelection();
                    return started(paths.summary, summaryFilter) && started(paths.plans, pageFilter);
                }, '商品自选抖音号计划请求', 3000).catch((error) => {
                    if (error.message !== '等待商品自选抖音号计划请求超时') throw error;
                    return false;
                });
                if (!observed) await searchPlansByDouyin(job, keyword);
                const template = await waitForPlanResponse(job, paths.plans,
                    pageFilter, after, '抖音号计划列表首页响应');
                const first = planResponseData(template);
                const summary = await waitForPlanResponse(job, paths.summary, summaryFilter, after, '抖音号计划汇总响应')
                    .then(planResponseData).catch((error) => {
                        if (error.message !== '等待抖音号计划汇总响应超时') throw error;
                        verifyProductSelfSelection();
                        verifyShop(job, shop, expectedAccount);
                        const totalNum = visiblePlanTotal(keyword, first);
                        if (totalNum === undefined) throw error;
                        return { totalNum };
                    });
                return { after, summary, template, first };
            } catch (error) {
                if (error !== selfSelectionChanged || attempt === 2) throw error;
            }
        }
    }

    function buildPage(job, expectedAccount, keyword) {
        const collectingMaterials = collectionPhase(job) === 'materials';
        const url = new URL(collectingMaterials ? materialPage : productPage, origin);
        url.searchParams.set('aavid', expectedAccount);
        if (!collectingMaterials) {
            const { startDate, endDate } = jobRange(job);
            url.searchParams.set('campaignType', '1');
            url.searchParams.set('dateRange', `${startDate},${endDate}`);
            url.searchParams.set('uniTab', 'ad');
            url.hash = '?' + new URLSearchParams({
                marGoal: '1', uniVideoTab: '1', overallPromViewTab: 'plan', smartBidType: '7',
                page: '1', pageSize: '10', sortType: 'desc', searchOption: '4', searchValue: keyword
            });
        }
        return url;
    }

    function planSnapshot(plan, required, optional) {
        const id = plan.id;
        return {
            id,
            name: businessData(plan.name || id),
            details: businessData({ ...plan, ...optional?.adInfos?.find((item) => item.id === id) }),
            metrics: businessData({ ...required.adStatsMap?.[id]?.metrics, ...optional?.adStatsMap?.[id]?.metrics }),
            goods: businessData(optional?.adGoodsMap?.[id] ?? required.adGoodsMap?.[id] ?? []),
            pairs: businessData(optional?.adId2PairsMap?.[id] ?? {}),
            accounts: businessData(optional?.adRoomInfoMap?.[id] ?? required.adRoomInfoMap?.[id] ?? []),
            dimensions: businessData(optional?.adDimensionsMap?.[id] ?? required.adDimensionsMap?.[id] ?? {}),
            materials: businessData(optional?.adShowMaterialInfoMap?.[id] ?? []),
            recommendedRoi: businessData(optional?.suggestedRoi2GoalMap?.[id] ?? {})
        };
    }

    async function collectProducts(job, shop, expectedAccount, keyword) {
        const { after, summary, template, first } = await prepareProductQuery(job, shop, expectedAccount, keyword);
        verifyShop(job, shop, expectedAccount);
        const total = parseCount(summary.totalNum, '计划总数');
        const pageSize = parseCount(template.body.Params.PageParams.PageSize, '计划每页条数');
        if (!pageSize) throw new Error('千川未返回有效的计划每页条数');
        const pageCount = Math.max(1, Math.ceil(total / pageSize));
        const concurrency = Math.max(1, Math.min(10, Number(job.concurrency) || 1));
        let optionalTemplate;
        if (total && first.sessionId) {
            optionalTemplate = await waitForPlanResponse(job, paths.planOptional, (body) =>
                (body.SessionId ?? body.SessionID) === first.sessionId, after, '计划列表补充响应', 2500).catch((error) => {
                if (error.message !== '等待计划列表补充响应超时') throw error;
            });
        }

        const planIds = new Set();
        const planRows = [];
        const products = new Map();
        const listPages = [];

        function rememberPlanId(plan, ids) {
            if (typeof plan?.id !== 'string' || !/^\d+$/.test(plan.id)
                || ids.has(plan.id) || String(plan.advId) !== expectedAccount) {
                throw new Error('计划分页重复或所属账户发生变化');
            }
            ids.add(plan.id);
        }

        function storePage(page, required, optional) {
            verifyShop(job, shop, expectedAccount);
            const rows = required.adInfos ?? (total === 0 ? [] : null);
            const expectedRows = Math.min(pageSize, total - (page - 1) * pageSize);
            if (!Array.isArray(rows) || rows.length !== expectedRows
                || (required.pagination?.page != null && Number(required.pagination.page) !== page)) {
                throw new Error(`计划列表第 ${page} 页数据不完整`);
            }
            for (const plan of rows) {
                rememberPlanId(plan, planIds);
                const row = planSnapshot(plan, required, optional);
                planRows.push(row);
                for (const item of row.goods) {
                    if (typeof item?.id !== 'string' || !item.id) continue;
                    const product = products.get(item.id) || {
                        id: item.id, name: item.name || item.id, details: item, spendCents: null, plans: []
                    };
                    if (product.plans.at(-1)?.id !== row.id) product.plans.push({ id: row.id, name: row.name });
                    products.set(item.id, product);
                }
            }
            listPages.push({ page, required: businessData(required), ...(optional && { optional: businessData(optional) }) });
        }

        async function replay(result, body) {
            verifyShop(job, shop, expectedAccount);
            if (typeof result.replay !== 'function') throw new Error('未监听到可复用的计划列表请求，请继续任务重试');
            const response = await result.replay(JSON.stringify(body));
            verifyShop(job, shop, expectedAccount);
            return planResponseData(response);
        }

        function fetchRequiredPage(page, adFilter) {
            const { Params } = template.body;
            return replay(template, {
                ...template.body, Params: {
                    ...Params, ...(adFilter ? { AdFilter: adFilter } : {}),
                    PageParams: { ...Params.PageParams, Page: page }
                }
            });
        }

        async function fetchPage(page) {
            const required = await fetchRequiredPage(page);
            const optional = optionalTemplate && required.sessionId
                ? await replay(optionalTemplate, {
                    ...optionalTemplate.body, SessionId: required.sessionId, SessionID: required.sessionId
                })
                : undefined;
            return { page, required, optional };
        }

        async function collectPlanDay(date) {
            const { AdFilter } = template.body.Params;
            const timeRange = { StartTime: dateStart(date), EndTime: dateEnd(date) };
            const adFilter = AdFilter.DataTimeRange
                ? { ...AdFilter, DataTimeRange: { ...AdFilter.DataTimeRange, ...timeRange } }
                : { ...AdFilter, ...timeRange };
            const items = [];
            const seen = new Set();
            const pageLimit = pageCount + 1;
            showStatus(`${shop} 采集 ${date} 乘方单日指标`);
            for (let start = 1; start <= pageLimit; start += concurrency) {
                const pages = Array.from({ length: Math.min(concurrency, pageLimit - start + 1) }, (_, index) => start + index);
                const batch = await Promise.allSettled(pages.map((page) => fetchRequiredPage(page, adFilter)));
                for (const [index, result] of batch.entries()) {
                    if (result.status === 'rejected') throw result.reason;
                    const data = result.value;
                    const rows = data.adInfos;
                    const page = pages[index];
                    if (!Array.isArray(rows) || rows.length > pageSize
                        || (data.pagination?.page != null && Number(data.pagination.page) !== page)
                        || (data.pagination?.pageSize != null && Number(data.pagination.pageSize) !== pageSize)) {
                        throw new Error(`单日计划列表第 ${page} 页数据不完整`);
                    }
                    for (const plan of rows) {
                        rememberPlanId(plan, seen);
                        if (planIds.has(plan.id)) {
                            items.push({ id: plan.id, metrics: trendMetrics(data.adStatsMap?.[plan.id]?.metrics) });
                        }
                    }
                    if (items.length === planIds.size || rows.length < pageSize) return items;
                }
                if (start + concurrency <= pageLimit) await new Promise((resolve) => setTimeout(resolve, pageBatchDelay));
            }
            throw new Error('单日计划列表分页未完成');
        }

        storePage(1, first, optionalTemplate && planResponseData(optionalTemplate));
        showStatus(`${shop} 采集计划 ${planIds.size}/${total}`);
        for (let start = 2; start <= pageCount; start += concurrency) {
            const pages = Array.from({ length: Math.min(concurrency, pageCount - start + 1) }, (_, index) => start + index);
            const batch = await Promise.all(pages.map(fetchPage));
            for (const { page, required, optional } of batch) storePage(page, required, optional);
            showStatus(`${shop} 采集计划 ${planIds.size}/${total}`);
            if (start + concurrency <= pageCount) await new Promise((resolve) => setTimeout(resolve, pageBatchDelay));
        }
        const dailyMetrics = planIds.size ? await collectDailyMetrics(job, shop, expectedAccount, collectPlanDay) : [];
        return {
            plansChecked: planIds.size, planRows, productCount: products.size,
            products: [], allProducts: [...products.values()],
            summary: businessData(summary.totalMetrics?.metrics ?? {}), listPages,
            ...(dailyMetrics.length ? { dailyMetrics } : {})
        };
    }

    function compactSyncedArchive(kind, archive) {
        if (!archive || typeof archive !== 'object') return archive;
        if (kind === 'materials') {
            return {
                startDate: archive.startDate, endDate: archive.endDate,
                total: archive.total,
                rowCount: archive.rowCount ?? (archive.rows ?? archive.items ?? []).length,
                collectedAt: archive.collectedAt, synced: true
            };
        }
        if (kind === 'products') {
            return {
                startDate: archive.startDate, endDate: archive.endDate,
                date: archive.date, keyword: archive.keyword,
                plansChecked: archive.plansChecked, productCount: archive.productCount,
                products: (archive.products || []).slice(0, 5),
                ...(archive.attributionIssues ? { attributionIssues: archive.attributionIssues } : {}),
                collectedAt: archive.collectedAt, synced: true
            };
        }
        if (kind === 'associations') {
            return {
                collectedAt: archive.collectedAt,
                itemCount: archive.itemCount ?? (archive.items ?? []).length,
                synced: true
            };
        }
        return archive;
    }

    function pruneOldArchives() {
        if (typeof GM_listValues !== 'function' || typeof GM_deleteValue !== 'function') return;
        const cutoff = new Date(Date.parse(`${today()}T00:00:00Z`) - 7 * 86400000).toISOString().slice(0, 10);
        const archivePrefix = `${prefix}:archive:`;
        for (const key of GM_listValues()) {
            if (!key.startsWith(archivePrefix)) continue;
            const parts = key.slice(archivePrefix.length).split(':');
            if (parts[2] && parts[2] < cutoff) GM_deleteValue(key);
        }
    }

    async function syncForJob(job, shop, date, kind, archive) {
        try {
            await syncSnapshot(shop, date, kind, archive);
            GM_setValue(archiveKey(kind, shop, date, kind === 'products' ? (job.accounts[shop] || '') : ''), compactSyncedArchive(kind, archive));
        } catch (error) {
            job.errors.push(`${shop} ${date} 已本地归档，${error.message}`);
        }
    }

    async function captureStage(job, shop, phase, date, keyword, key) {
        await waitFor(job, () => currentShop() && account(), '千川账户');
        if (currentShop() !== shop) await switchShop(job, shop);
        const expectedAccount = account();
        verifyShop(job, shop, expectedAccount);
        const target = buildPage(job, expectedAccount, keyword);
        const preparation = job.type === 'batch' ? `${phase}:${expectedAccount}` : expectedAccount;
        if (job.prepared !== preparation || location.pathname !== target.pathname) {
            job.prepared = preparation;
            writeJob(job);
            if (location.pathname === target.pathname && location.search === target.search) {
                if (location.hash !== target.hash) location.replace(target.href);
                location.reload();
            } else {
                location.assign(target.href);
            }
            return null;
        }
        const material = phase === 'materials';
        const result = material
            ? await collectMaterials(job, shop, expectedAccount)
            : await collectProducts(job, shop, expectedAccount, keyword);
        verifyShop(job, shop, expectedAccount);
        const archive = {
            ...result,
            ...(material ? {} : { ...jobRange(job), date, keyword }),
            collectedAt: new Date().toISOString()
        };
        GM_setValue(key, archive);
        if (material && archive.audience?.length) {
            const daily = archive.dailyAudience ?? [];
            const expected = archive.audience.length * (1 + daily.length) * selectedAudienceDimensions(job).length * audienceMetrics.length;
            const collected = [archive.audience, ...daily.map(({ items }) => items)]
                .flat().reduce((count, item) => count + item.reports.length, 0);
            if (collected < expected) job.errors.push(`${shop} 素材人群已采集 ${collected}/${expected} 项`);
        }
        return archive;
    }

    function resetBatchShop(job) {
        const order = job.phaseOrder || ['materials', 'products'];
        job.phase = order[0];
        job.materialCollectedAt = '';
        job.productCollectedAt = '';
        job.materialSynced = false;
        job.prepared = '';
    }

    async function collectShopPerformance(job, shop) {
        const accountName = shop === 'chikoku女鞋旗舰店' ? `${shop}-6` : shop;
        const isActive = () => readJob()?.id === job.id;
        await waitFor(job, currentShop, '千川账户');
        if (currentShop() !== accountName) await switchShop(job, accountName);
        const advertiser = await waitFor(job, () => livePerformanceAccount(shop), '当前千川账户 ID');
        const verifyLiveShop = () => {
            if (!isActive()) throw new Error('采集已停止');
            if (currentShop() !== accountName || livePerformanceAccount(shop) !== advertiser) throw new Error('千川账户已切换，请重新采集');
        };
        verifyLiveShop();

        const entry = `${shop}:${advertiser}`;
        const detailRoute = () => /^\/(?:overall-prom|uni-prom)\/detail\/?$/.test(location.pathname);
        const listRoute = () => /^\/(?:overall-prom|uni-prom\/overall)\/?$/.test(location.pathname);
        if (job.prepared !== entry || !detailRoute()) {
            if (!listRoute()) {
                const menu = await waitFor(job, () => exact(
                    '[data-e2e*="navigatormenu_overall"], #navigator-menu [id^="firstTitle_"], [class*="navigator-first"], header a', '乘方'
                ), '乘方导航');
                menu.click();
                await waitFor(job, listRoute, '乘方投放管理');
            }
            verifyLiveShop();
            job.prepared = entry;
            writeJob(job);
            await openLivePerformanceDetail(shop, isActive);
        }

        const scope = await waitFor(job, () => livePerformanceDetailScope(shop), '直播计划详情');
        if (scope.account !== advertiser) throw new Error('直播计划不属于当前千川账户');
        await ensureLivePerformanceTemplate(job, shop, scope);

        const controller = new AbortController();
        livePerformanceAbort = controller;
        try {
            const range = jobRange(job);
            const rows = await collectLivePerformance(scope, range.startDate, range.endDate, {
                signal: controller.signal,
                onProgress: ({ completed, total }) => {
                    if (readJob()?.id !== job.id) controller.abort();
                    else showStatus(`${shop} 直播业绩 ${completed}/${total} 天`);
                }
            });
            verifyLiveShop();
            if (livePerformanceDetailScope(shop)?.planId !== scope.planId) throw new Error('直播计划已切换，请重试');
            return { ...range, rows, collectedAt: new Date().toISOString() };
        } finally {
            if (livePerformanceAbort === controller) livePerformanceAbort = undefined;
        }
    }

    async function runLivePerformance(job) {
        while (readJob()?.id === job.id && job.shopIndex < job.shops.length) {
            const shop = job.shops[job.shopIndex];
            showStatus(`${shop} ${job.shopIndex + 1}/${job.shops.length} 直播业绩`);
            const key = archiveKey('performance', shop, job.date, job.performancePeriod);
            let report;
            try {
                const collected = await collectShopPerformance(job, shop);
                if (readJob()?.id !== job.id) return;
                const previous = GM_getValue(key, null);
                if (Date.parse(previous?.collectedAt) > Date.parse(collected.collectedAt)) {
                    report = previous;
                } else {
                    report = { ...collected, archiveRevision: crypto.randomUUID() };
                    GM_setValue(key, report);
                    if (previous) GM_deleteValue(livePerformanceSyncKey(key, previous));
                }
            } catch (error) {
                if (readJob()?.id !== job.id) return;
                job.paused = true;
                job.prepared = '';
                job.error = `${shop} ${error.message}`;
                writeJob(job);
                showStatus(`直播业绩已暂停 ${job.error}`, true);
                return;
            }
            renderArchive();
            try {
                const result = await syncLivePerformanceArchive(key, shop, job.date, report);
                if (result !== 'synced' && livePerformanceSyncState(key, report).syncError) job.liveSyncPending = true;
            } catch {
                job.liveSyncPending = true;
            }
            if (readJob()?.id !== job.id) return;
            job.shopIndex++;
            job.prepared = '';
            writeJob(job);
            renderArchive();
        }
        if (readJob()?.id !== job.id) return;
        sessionStorage.removeItem(jobKey);
        const message = job.liveSyncPending ? '直播业绩采集完成，请查看回传状态' : '直播业绩采集完成，可按店铺导出明细';
        showStatus(message, false, 'performance');
        showToast(message);
    }

    function livePerformanceCsv(rows) {
        const lines = ['日期,时段,消耗,GMV,1小时内退款率'];
        for (const { date, time, cost, gmv, refundRate1h } of rows) {
            const refund = refundRate1h == null ? '' : `${Number((Number(refundRate1h) * 100).toFixed(4))}%`;
            lines.push([date, time, cost, gmv, refund].join(','));
        }
        return '\uFEFF' + lines.join('\r\n');
    }

    function livePerformanceMonthRange(month, currentDay) {
        if (typeof month !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) return null;
        const startDate = `${month}-01`;
        if (startDate > currentDay) return null;
        const next = new Date(`${startDate}T00:00:00Z`);
        next.setUTCMonth(next.getUTCMonth() + 1);
        const nextStart = next.toISOString().slice(0, 10);
        return { startDate, endDate: nextStart <= currentDay ? nextStart : currentDay };
    }

    async function run(job) {
        if (job.paused) return;
        if (job.type === 'performance') return runLivePerformance(job);
        const batch = job.type === 'batch';
        const order = job.phaseOrder || ['materials', 'products'];
        const date = job.date;
        const { startDate, endDate } = jobRange(job);
        const matchesMaterialRange = (archive) => archive.startDate === startDate && archive.endDate === endDate;
        while (job.shopIndex < job.shops.length) {
            const shop = job.shops[job.shopIndex];
            const keyword = job.accounts[shop] || '';
            const phase = collectionPhase(job);
            const material = phase === 'materials';
            const firstPhase = order[0];
            const isFirst = phase === firstPhase;
            const key = archiveKey(phase, shop, date, material ? '' : keyword);
            const matKey = archiveKey('materials', shop, date);
            const prodKey = archiveKey('products', shop, date, keyword);
            const label = `${shop} ${job.shopIndex + 1}/${job.shops.length}`;
            showStatus(batch ? `${label} ${material ? '推商品素材' : '乘方商品计划'}` : label);
            try {
                const prevPhase = order[0];
                const savedPrev = batch && !isFirst
                    ? GM_getValue(prevPhase === 'materials' ? matKey : prodKey, null)
                    : null;
                const expectedPrevAt = prevPhase === 'materials' ? job.materialCollectedAt : job.productCollectedAt;
                if (batch && !isFirst && (!savedPrev || savedPrev.collectedAt !== expectedPrevAt
                    || (prevPhase === 'materials' && !matchesMaterialRange(savedPrev)))) {
                    resetBatchShop(job);
                    writeJob(job);
                    continue;
                }
                const expectedCurAt = material ? job.materialCollectedAt : job.productCollectedAt;
                let archive = batch && !isFirst && expectedCurAt ? GM_getValue(key, null) : null;
                if (!archive || archive.collectedAt !== expectedCurAt || (material && !matchesMaterialRange(archive))) {
                    if (material) job.materialSynced = false;
                    archive = await captureStage(job, shop, phase, date, keyword, key);
                    if (!archive) return;
                }
                if (readJob()?.id !== job.id) return;
                if (!batch) {
                    await syncForJob(job, shop, date, phase, archive);
                } else if (isFirst) {
                    if (material) job.materialCollectedAt = archive.collectedAt;
                    else job.productCollectedAt = archive.collectedAt;
                    job.phase = order[1];
                    job.prepared = '';
                    writeJob(job);
                    pruneOldArchives();
        renderArchive();
                    continue;
                } else {
                    if (material) job.materialCollectedAt = archive.collectedAt;
                    else job.productCollectedAt = archive.collectedAt;
                    writeJob(job);
                    showStatus(`${label} 回传素材与商品计划`);
                    const matArchive = material ? archive : savedPrev;
                    const prodArchive = material ? savedPrev : archive;
                    if (!job.materialSynced) {
                        await syncSnapshot(shop, date, 'materials', matArchive);
                        if (readJob()?.id !== job.id) return;
                        GM_setValue(matKey, compactSyncedArchive('materials', matArchive));
                        const assocKey = archiveKey('associations', shop, date);
                        const savedAssoc = GM_getValue(assocKey, null);
                        if (savedAssoc?.items?.length) {
                            await syncSnapshot(shop, date, 'associations', savedAssoc);
                            if (readJob()?.id !== job.id) return;
                            GM_setValue(assocKey, compactSyncedArchive('associations', savedAssoc));
                        }
                        job.materialSynced = true;
                        writeJob(job);
                    }
                    await syncSnapshot(shop, date, 'products', prodArchive);
                    if (readJob()?.id !== job.id) return;
                    GM_setValue(prodKey, compactSyncedArchive('products', prodArchive));
                }
            } catch (error) {
                if (readJob()?.id !== job.id) return;
                if (batch) {
                    job.paused = true;
                    job.prepared = '';
                    job.error = `${shop} ${material ? '推商品素材' : '乘方商品计划'} ${error.message}`;
                    writeJob(job);
                    showStatus(`任务已暂停 ${job.error}`, true);
                    pruneOldArchives();
        renderArchive();
                    return;
                }
                job.errors.push(`${shop} ${error.message}`);
            }
            if (readJob()?.id !== job.id) return;
            job.shopIndex++;
            if (batch) resetBatchShop(job);
            else job.prepared = '';
            writeJob(job);
            pruneOldArchives();
        renderArchive();
        }
        sessionStorage.removeItem(jobKey);
        const doneMsg = job.errors.length ? job.errors.join('；') : '三家店铺采集并同步完成';
        showStatus(doneMsg, job.errors.length > 0, 'products');
        if (!job.errors.length) showToast('三家店铺采集完成，已自动同步到后台！');
    }

    function mountPanel() {
        if (!document?.body || typeof document.createElement !== 'function' || document.getElementById?.('xiaozhushou-qianchuan')) return;
        const host = document.createElement('div');
        host.id = 'xiaozhushou-qianchuan';
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = `
            <style>
                :host{all:initial;position:fixed;top:68px;right:20px;z-index:2147483646;font:13px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display","PingFang SC","Microsoft YaHei",sans-serif;color:#1d1d1f;-webkit-font-smoothing:antialiased}
                *{box-sizing:border-box}
                [hidden]{display:none!important}
                button,input{font:inherit}
                button{cursor:pointer;border:1px solid rgba(255,255,255,0.85);border-radius:11px;padding:8px 13px;color:#1d1d1f;background:rgba(255,255,255,0.68);font-weight:500;box-shadow:0 2px 8px rgba(15,23,42,0.06),inset 0 1px 0 rgba(255,255,255,0.92);transition:background-color .18s cubic-bezier(0.23,1,0.32,1),box-shadow .18s cubic-bezier(0.23,1,0.32,1),transform .12s ease}
                button:hover:not(:disabled){background:rgba(255,255,255,0.90);box-shadow:0 4px 12px rgba(15,23,42,0.09),inset 0 1px 0 rgba(255,255,255,0.96)}
                button:active:not(:disabled){transform:scale(0.985)}
                button:disabled{cursor:not-allowed;opacity:.48}
                :focus-visible{outline:2px solid #0071e3;outline-offset:2px}
                .toggle,.primary{background:linear-gradient(180deg,rgba(10,132,255,0.92) 0%,rgba(0,113,227,0.98) 100%);color:#fff;border-color:rgba(255,255,255,0.35);box-shadow:0 6px 18px rgba(0,113,227,0.28),inset 0 1px 0 rgba(255,255,255,0.38)}
                .toggle:hover:not(:disabled),.primary:hover:not(:disabled){background:linear-gradient(180deg,rgba(20,140,255,0.96) 0%,rgba(0,104,212,1) 100%);box-shadow:0 8px 22px rgba(0,113,227,0.34),inset 0 1px 0 rgba(255,255,255,0.45)}
                .toggle{display:inline-flex;align-items:center;gap:6px;margin-left:auto;border-radius:999px;padding:9px 16px;font-weight:600;cursor:grab;touch-action:none;user-select:none}
                .toggle:active{cursor:grabbing}
                .wrap{position:fixed;top:20px;right:20px;width:min(420px,calc(100vw - 32px));max-height:calc(100vh - 84px);overflow-y:auto;border:1px solid rgba(255,255,255,0.82);border-radius:22px;background:rgba(255,255,255,0.64);backdrop-filter:blur(28px) saturate(180%);-webkit-backdrop-filter:blur(28px) saturate(180%);box-shadow:0 24px 60px rgba(15,23,42,0.14),0 4px 16px rgba(15,23,42,0.06),inset 0 1px 1.5px rgba(255,255,255,0.92)}
                .wrap::-webkit-scrollbar{width:6px}
                .wrap[data-collecting]{width:min(355px,calc(100vw - 32px))}
                @media (min-width:361px){
                    .wrap[data-collecting] .grid-range{grid-template-columns:repeat(2,minmax(0,1fr))}
                }
                .wrap::-webkit-scrollbar-thumb{background:rgba(15,23,42,0.16);border-radius:999px}
                .wrap::-webkit-scrollbar-track{background:transparent}
                header{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;padding:13px 16px;border-bottom:1px solid rgba(15,23,42,0.06);background:rgba(255,255,255,0.52);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);cursor:grab;touch-action:none;user-select:none}
                header:active{cursor:grabbing}
                .header-title{display:flex;align-items:center;gap:8px}
                .header-dot{width:8px;height:8px;border-radius:50%;background:#15803d;box-shadow:0 0 0 3px rgba(22,163,74,0.16)}
                header strong{font-size:15px;font-weight:600;color:#1d1d1f;letter-spacing:-.01em}
                header button{border:0;background:rgba(15,23,42,0.05);box-shadow:none;font-size:16px;line-height:1;width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border-radius:999px;color:#6e6e73;padding:0}
                header button:hover:not(:disabled){background:rgba(15,23,42,0.10);color:#1d1d1f;box-shadow:none}
                main{padding:14px;display:grid;gap:12px}
                .collection-tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;margin:12px 14px 0;padding:3px;border:1px solid rgba(15,23,42,0.07);border-radius:999px;background:rgba(15,23,42,0.06)}
                .collection-tabs button{width:auto;height:auto;min-width:0;min-height:36px;line-height:1.3;padding:6px 10px;border:0;border-radius:999px;background:transparent;box-shadow:none;color:#6e6e73;font-size:13px;font-weight:500;touch-action:manipulation;transition:transform .17s cubic-bezier(0.22,1,0.36,1),opacity .15s ease}
                .collection-tabs button:not([aria-selected="true"]):hover:not(:disabled){background:rgba(255,255,255,0.55);color:#1d1d1f;box-shadow:none}
                .collection-tabs button[aria-selected="true"],.collection-tabs button[aria-selected="true"]:hover:not(:disabled){background:rgba(255,255,255,0.96);color:#0071e3;font-weight:600;box-shadow:0 2px 6px rgba(15,23,42,0.10),inset 0 1px 0 rgba(255,255,255,0.95)}
                .collection-tabs button:focus-visible{outline-offset:1px}
                .collection-tabs button:active:not(:disabled){transform:scale(.97)}
                .collection-panel{min-width:0;display:grid;gap:12px}
                .collection-feedback{display:grid;gap:8px}
                .feedback-slot:not(:has(.job-actions:not([hidden]),.progress-card:not([hidden]),.status:not(:empty))){display:none}
                fieldset{margin:0;padding:0;border:0;min-width:0;display:grid;gap:10px}
                .card-group{background:rgba(255,255,255,0.58);border:1px solid rgba(255,255,255,0.86);border-radius:14px;padding:11px 12px;box-shadow:0 4px 18px rgba(15,23,42,0.04),inset 0 1px 0 rgba(255,255,255,0.92)}
                .grid-archive{display:grid;grid-template-columns:1fr 1fr;gap:8px}
                .grid-range{display:grid;grid-template-columns:1fr 1fr 72px;gap:8px}
                .grid-range[data-view="performance"]{grid-template-columns:repeat(2,minmax(0,1fr))}
                .shortcut-bar{display:grid;grid-template-columns:1fr;padding:3px;border-radius:999px;background:rgba(15,23,42,0.06);border:1px solid rgba(15,23,42,0.07)}
                .shortcut-btn{border:0;background:transparent;box-shadow:none;padding:5px 4px;font-size:12px;font-weight:500;border-radius:999px;color:#6e6e73}
                .shortcut-btn:hover:not(:disabled){background:rgba(255,255,255,0.55);color:#1d1d1f;box-shadow:none}
                .shortcut-btn[aria-pressed="true"]{background:rgba(255,255,255,0.96);color:#0071e3;font-weight:600;box-shadow:0 2px 6px rgba(15,23,42,0.10),inset 0 1px 0 rgba(255,255,255,0.95)}
                .field{display:grid;gap:5px}
                .field-label{font-size:12px;font-weight:500;color:#6e6e73}
                input,select{width:100%;min-width:0;border:1px solid rgba(15,23,42,0.09);border-radius:10px;background:rgba(255,255,255,0.78);padding:7px 10px;color:#1d1d1f;font-size:13px;font-variant-numeric:tabular-nums;box-shadow:inset 0 1px 2px rgba(15,23,42,0.03);transition:border-color .15s ease,box-shadow .15s ease,background-color .15s ease}
                input:focus,select:focus{outline:none;background:#fff;border-color:rgba(0,113,227,0.65);box-shadow:0 0 0 3.5px rgba(0,113,227,0.14)}
                input:disabled,select:disabled{background:rgba(255,255,255,0.45);color:#6e6e73}
                .actions{display:grid;grid-template-columns:minmax(0,1fr);gap:9px}
                .actions button{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:9px 12px}
                .live-card{padding:12px;border:1px solid rgba(255,255,255,.86);border-radius:15px;background:rgba(255,255,255,.62);box-shadow:0 4px 18px rgba(15,23,42,.05),inset 0 1px 0 rgba(255,255,255,.92)}
                .live-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
                .live-card-head h2{margin:0;font-size:13px;font-weight:650;line-height:1.4}
                .live-control{display:grid;gap:10px}
                .live-control-actions{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:8px}
                .live-control-actions input,.live-control-actions button{min-height:36px}
                .live-control-actions button{white-space:nowrap}
                .live-switch{display:inline-grid;position:relative;flex:none;width:40px;height:24px;cursor:pointer;touch-action:manipulation}
                .live-switch input{position:absolute;inset:0;z-index:1;appearance:none;width:100%;height:100%;margin:0;padding:0;opacity:0;cursor:pointer}
                .live-switch span{display:block;border:1px solid rgba(15,23,42,.10);border-radius:999px;background:rgba(118,118,128,.24);box-shadow:inset 0 1px 2px rgba(15,23,42,.08)}
                .live-switch span::before{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(15,23,42,.18);transition:transform .2s cubic-bezier(0.22,1,0.36,1)}
                .live-switch input:checked + span{background:#16824b;border-color:#16824b}
                .live-switch input:checked + span::before{transform:translateX(16px)}
                .live-switch input:focus-visible + span{outline:2px solid #0071e3;outline-offset:2px}
                .live-switch input:disabled + span{opacity:.52;cursor:not-allowed}
                .live-range{padding-top:8px;border-top:1px solid rgba(15,23,42,.08)}
                .live-summary{display:flex;align-items:center;gap:8px;min-height:25px;color:#1d1d1f;font-size:12px;font-weight:600;cursor:pointer;list-style:none}
                .live-summary::-webkit-details-marker{display:none}
                .live-summary::after{content:"";flex:none;width:6px;height:6px;margin:0 3px 0 2px;border:solid #63636b;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg);transition:transform .18s cubic-bezier(0.22,1,0.36,1)}
                details[open] > .live-summary::after{transform:translateY(-1px) rotate(45deg)}
                .live-range-label{flex:1;min-width:0;overflow:hidden;color:#6e6e73;font-size:11.5px;font-weight:500;font-variant-numeric:tabular-nums;text-align:right;text-overflow:ellipsis;white-space:nowrap}
                .live-range .grid-range{margin-top:8px}
                .live-vault{display:grid;gap:9px}
                .live-vault-count{font-variant-numeric:tabular-nums}
                .live-file-list{display:grid;gap:6px}
                .live-file-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border:1px solid rgba(15,23,42,.08);border-radius:10px;background:rgba(15,23,42,.035)}
                .live-file-row[data-ready="true"]{background:rgba(22,163,74,.055);border-color:rgba(22,163,74,.18)}
                .live-file-meta{display:grid;gap:1px;min-width:0}
                .live-file-name{font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
                .live-file-detail{color:#6e6e73;font-size:11.5px;overflow-wrap:anywhere}
                .live-sync-state{margin-left:5px;font-weight:600}
                .live-sync-state[data-state="synced"]{color:#15803d}
                .live-sync-state[data-state="error"]{color:#b91c1c}
                .live-file-actions,.live-vault-footer{display:flex;justify-content:flex-end;flex:none;gap:5px}
                .live-log-drawer .live-summary{font-size:13px}
                .live-log-drawer .badge{margin-left:auto}
                .live-log-list{max-height:150px;margin:8px 0 0;padding:8px 9px;overflow:auto;border-radius:9px;background:rgba(15,23,42,.055);color:#3a3a3c;list-style:none;font:11.5px/1.55 ui-monospace,Consolas,"Microsoft YaHei",monospace;overflow-wrap:anywhere}
                .live-log-list:empty{display:none}
                .live-log-list li + li{margin-top:4px}
                .live-log-list [data-level="error"]{color:#b91c1c}
                .live-log-list [data-level="warn"]{color:#92400e}
                .job-actions{display:grid;grid-template-columns:1fr 1fr;gap:9px}
                .job-actions[hidden]{display:none!important}
                .job-actions #resume[hidden] + #stop{grid-column:1/-1}
                .stop-btn{width:100%;color:#dc2626;border-color:rgba(239,68,68,0.28);background:rgba(254,226,226,0.68);box-shadow:0 2px 10px rgba(220,38,38,0.10),inset 0 1px 0 rgba(255,255,255,0.75)}
                .stop-btn:hover:not(:disabled){background:rgba(254,202,202,0.82)}
                .progress-card{background:rgba(255,255,255,0.62);border:1px solid rgba(255,255,255,0.88);border-radius:14px;padding:11px 12px;display:grid;gap:9px;box-shadow:0 4px 18px rgba(15,23,42,0.04),inset 0 1px 0 rgba(255,255,255,0.92)}
                .progress-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
                .progress-title{font-size:12.5px;font-weight:600;color:#1d1d1f}
                .progress-meta{display:flex;align-items:center;gap:6px;font-size:12px;font-variant-numeric:tabular-nums}
                .progress-pct{font-weight:700;color:#0071e3}
                .progress-pct[data-state="paused"]{color:#dc2626}
                .progress-pct[data-state="done"]{color:#15803d}
                .progress-track{height:6px;border-radius:999px;background:rgba(15,23,42,0.08);overflow:hidden}
                .progress-fill{height:100%;width:0%;border-radius:999px;background:linear-gradient(90deg,#0a84ff,#30d158);transition:width .28s cubic-bezier(0.22,1,0.36,1)}
                .progress-fill[data-state="paused"]{background:linear-gradient(90deg,#f59e0b,#ef4444)}
                .progress-fill[data-state="done"]{background:linear-gradient(90deg,#22c55e,#16a34a)}
                .progress-shops{display:grid;gap:5px}
                .progress-shop{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;border-radius:9px;background:rgba(255,255,255,0.52);font-size:12px}
                .progress-shop[data-state="active"]{background:rgba(0,113,227,0.08);border:1px solid rgba(0,113,227,0.18)}
                .progress-shop[data-state="paused"]{background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.20)}
                .progress-shop[data-state="done"]{background:rgba(22,163,74,0.08)}
                .progress-shop-left{display:flex;align-items:center;gap:6px;min-width:0}
                .progress-shop-dot{width:7px;height:7px;border-radius:50%;flex:none;background:rgba(15,23,42,0.22)}
                .progress-shop[data-state="active"] .progress-shop-dot{background:#0071e3;box-shadow:0 0 0 3px rgba(0,113,227,0.18)}
                .progress-shop[data-state="paused"] .progress-shop-dot{background:#dc2626;box-shadow:0 0 0 3px rgba(220,38,38,0.18)}
                .progress-shop[data-state="done"] .progress-shop-dot{background:#16a34a}
                .progress-shop-name{font-weight:500;color:#1d1d1f;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
                .progress-shop-detail{font-size:11.5px;color:#6e6e73;white-space:nowrap;font-variant-numeric:tabular-nums}
                .progress-shop[data-state="active"] .progress-shop-detail{color:#0071e3;font-weight:500}
                .progress-shop[data-state="paused"] .progress-shop-detail{color:#b91c1c;font-weight:500}
                .progress-shop[data-state="done"] .progress-shop-detail{color:#15803d;font-weight:500}
                .status{margin:0;padding:9px 12px;border-radius:12px;font-size:12.5px;background:rgba(22,163,74,0.10);color:#15803d;border:1px solid rgba(22,163,74,0.22);backdrop-filter:blur(10px);overflow-wrap:anywhere}
                .status:empty{display:none}
                .status[data-error]{background:rgba(239,68,68,0.10);color:#b91c1c;border-color:rgba(239,68,68,0.24)}
                .results-section{display:grid;gap:8px}
                .results-head{display:flex;align-items:center;justify-content:space-between;gap:5px;padding:0 4px}
                .results-actions{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:5px}
                .results-title{font-size:12.5px;font-weight:600;color:#6e6e73}
                .export-btn{padding:5px 11px;font-size:12px;border-radius:999px;color:#1d1d1f}
                .results{display:grid;gap:8px}
                article{background:rgba(255,255,255,0.62);border:1px solid rgba(255,255,255,0.88);border-radius:14px;padding:11px 13px;box-shadow:0 4px 18px rgba(15,23,42,0.04),inset 0 1px 0 rgba(255,255,255,0.92);transition:background-color .15s ease}
                article:hover{background:rgba(255,255,255,0.76)}
                .article-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px}
                article h3{font-size:13.5px;font-weight:600;margin:0;color:#1d1d1f}
                .badge{font-size:11px;font-weight:500;padding:2px 8px;border-radius:999px;background:rgba(15,23,42,0.06);color:#6e6e73;white-space:nowrap}
                .badge[data-active]{background:rgba(22,163,74,0.12);color:#15803d}
                article p{margin:3px 0 0;font-size:12.5px;color:#6e6e73;font-variant-numeric:tabular-nums}
                .metric-line{color:#3a3a3c}
                ol.ranking-list{margin:8px 0 0;padding-left:20px;display:grid;gap:5px;font-variant-numeric:tabular-nums}
                ol.ranking-list li{color:#1d1d1f;font-size:12.5px}
                .ranking-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
                .ranking-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
                .ranking-spend{font-weight:600;color:#b45309;white-space:nowrap}
                .qc-toast{position:fixed;top:22px;left:50%;transform:translateX(-50%) translateY(-8px);z-index:2147483647;display:inline-flex;align-items:center;gap:8px;padding:10px 18px;border-radius:999px;background:rgba(255,255,255,0.88);backdrop-filter:blur(22px) saturate(180%);-webkit-backdrop-filter:blur(22px) saturate(180%);border:1px solid rgba(22,163,74,0.28);box-shadow:0 16px 40px rgba(15,23,42,0.16),inset 0 1px 0 rgba(255,255,255,0.95);color:#15803d;font-size:13px;font-weight:600;opacity:0;pointer-events:none;transition:opacity .22s ease,transform .22s cubic-bezier(0.22,1,0.36,1)}
                .qc-toast[data-visible="true"]{opacity:1;transform:translateX(-50%) translateY(0)}
                .qc-toast-dot{width:8px;height:8px;border-radius:50%;background:#16a34a;box-shadow:0 0 0 3px rgba(22,163,74,0.18)}
                @media (pointer:coarse){
                    .collection-tabs button{min-height:44px}
                }
                @media (max-width:360px){
                    .grid-archive,.grid-range,.grid-range[data-view="performance"],.live-control-actions{grid-template-columns:1fr}
                }
                @media (prefers-reduced-motion:reduce){
                    .collection-tabs button,.live-switch span::before,.live-summary::after{transition:none}
                    .collection-tabs button:active:not(:disabled){transform:none}
                }
            </style>
            <section class="wrap" aria-label="千川采集" hidden>
                <header>
                    <div class="header-title"><span class="header-dot" aria-hidden="true"></span><strong>千川采集</strong></div>
                    <button type="button" id="close" aria-label="收起面板">×</button>
                </header>
                <div class="collection-tabs" role="tablist" aria-label="千川采集功能">
                    <button type="button" id="productTab" role="tab" aria-controls="productPanel" aria-selected="true">商品统计</button>
                    <button type="button" id="liveTab" role="tab" aria-controls="livePanel" aria-selected="false" tabindex="-1">直播业绩</button>
                </div>
                <main id="productPanel" class="collection-panel" role="tabpanel" aria-labelledby="productTab">
                    <fieldset>
                        <div class="card-group" style="display:grid;gap:9px">
                            <div class="grid-archive">
                                <label class="field"><span class="field-label">归档日期</span><input id="archiveDate" type="date" required></label>
                                <label class="field">
                                    <span class="field-label">人群范围</span>
                                    <select id="audienceScope">
                                        <option value="full">完整人群</option>
                                        <option value="groups">仅八大人群</option>
                                    </select>
                                </label>
                            </div>
                            <div id="collectionRange" class="grid-range" data-view="products">
                                <label class="field"><span class="field-label">开始日期</span><input id="startDate" type="date" required></label>
                                <label class="field"><span class="field-label">结束日期</span><input id="endDate" type="date" required></label>
                                <label id="concurrencyField" class="field"><span class="field-label">并发数</span><input id="concurrency" type="number" min="1" max="10" value="${defaultConcurrency}" required></label>
                            </div>
                            <div class="shortcut-bar" role="group" aria-label="快捷时间范围">
                                <button type="button" id="recentDays" class="shortcut-btn" aria-pressed="true">近3天</button>
                            </div>
                        </div>
                        <div class="actions">
                            <button type="button" class="primary" id="batch">一键采集三店</button>
                        </div>
                    </fieldset>
                    <div id="productFeedback" class="feedback-slot"></div>
                    <section class="results-section" aria-label="归档结果">
                        <div class="results-head">
                            <span class="results-title">店铺归档</span>
                            <div class="results-actions">
                                <button type="button" id="sync" class="export-btn">同步到后台</button>
                                <button type="button" id="export" class="export-btn">导出本日归档</button>
                                <button type="button" id="clearCache" class="export-btn">清除缓存</button>
                            </div>
                        </div>
                        <div class="results"></div>
                    </section>
                </main>
                <main id="livePanel" class="collection-panel" role="tabpanel" aria-labelledby="liveTab" hidden>
                    <section class="live-card live-control" aria-labelledby="liveControlTitle">
                        <div class="live-card-head">
                            <h2 id="liveControlTitle">自动化总控</h2>
                            <label class="live-switch">
                                <input type="checkbox" role="switch" id="liveEnabled" aria-label="启用自动化总控">
                                <span aria-hidden="true"></span>
                            </label>
                        </div>
                        <div class="live-control-actions">
                            <label class="field"><span class="field-label">业绩月份</span><input type="month" id="liveMonth" required></label>
                            <button type="button" class="primary" id="performance" disabled>启动抓取</button>
                        </div>
                        <details class="live-range" id="liveRangeOptions">
                            <summary class="live-summary">日期范围<span class="live-range-label" id="liveRangeLabel"></span></summary>
                            <div class="grid-range" data-view="performance">
                                <label class="field"><span class="field-label">开始日期</span><input id="liveStartDate" type="date" required></label>
                                <label class="field"><span class="field-label">结束日期</span><input id="liveEndDate" type="date" required></label>
                            </div>
                        </details>
                        <div id="liveFeedback" class="feedback-slot"></div>
                    </section>
                    <section class="live-card live-vault" aria-labelledby="liveVaultTitle">
                        <div class="live-card-head">
                            <h2 id="liveVaultTitle">文件暂存与结果</h2>
                            <div class="results-actions">
                                <span class="badge live-vault-count" id="liveArchiveCount">0 / 3</span>
                                <button type="button" id="liveSync" class="export-btn" title="同步当前显示的店铺明细" disabled>同步到后台</button>
                            </div>
                        </div>
                        <div class="live-file-list" id="liveResults"></div>
                        <div class="live-vault-footer">
                            <button type="button" class="export-btn" id="liveClearCache">清除缓存</button>
                        </div>
                    </section>
                    <details id="liveLogDrawer" class="live-card live-log-drawer">
                        <summary class="live-summary">运行日志<span class="badge" id="liveLogCount">0</span></summary>
                        <ol class="live-log-list" id="liveLog"></ol>
                    </details>
                </main>
                <div id="collectionFeedback" class="collection-feedback">
                    <div class="job-actions" id="jobActions" hidden>
                        <button type="button" class="primary" id="resume" hidden>继续任务</button>
                        <button type="button" id="stop" class="stop-btn" hidden>停止采集</button>
                    </div>
                    <section class="progress-card" id="progressCard" aria-label="统计进度" hidden>
                        <div class="progress-head">
                            <span class="progress-title" id="progressTitle">采集进度</span>
                            <div class="progress-meta">
                                <span class="badge" id="progressBadge">采集中</span>
                                <span class="progress-pct" id="progressPct">0%</span>
                            </div>
                        </div>
                        <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="progressTrack">
                            <div class="progress-fill" id="progressFill"></div>
                        </div>
                        <div class="progress-shops" id="progressShops"></div>
                    </section>
                    <p class="status" role="status"></p>
                </div>
            </section>
            <button type="button" class="toggle" aria-expanded="false">w-小助手 千川</button>
            <div class="qc-toast" id="qcToast" role="status" aria-live="polite"><span class="qc-toast-dot"></span><span id="qcToastText"></span></div>
        `;
        document.body.append(host);
        const get = (id) => root.getElementById(id);
        const panel = root.querySelector('.wrap');
        const toggle = root.querySelector('.toggle');
        const controls = root.querySelector('fieldset');
        const status = root.querySelector('.status');
        const results = root.querySelector('.results');
        const archiveDate = get('archiveDate');
        const startDate = get('startDate');
        const endDate = get('endDate');
        const concurrency = get('concurrency');
        const audienceScope = get('audienceScope');
        const shortcut = root.querySelector('.shortcut-btn');
        const liveEnabled = get('liveEnabled');
        const liveMonth = get('liveMonth');
        const liveStart = get('liveStartDate');
        const liveEnd = get('liveEndDate');
        let syncing = false;
        let liveReports = new Map();
        let lastJobSnapshot = null;
        let lastProgressDetail = '';
        const stored = GM_getValue(settingsKey, {});
        const resumed = readJob();
        const savedConcurrency = Number(stored.concurrency);
        const legacyDefault = savedConcurrency === 5 && stored.concurrencyDefault == null;
        let preferredConcurrency = legacyDefault ? defaultConcurrency : (savedConcurrency || defaultConcurrency);
        let wasProductRunning = Boolean(resumed && resumed.type !== 'performance');

        function presetRange() {
            const anchor = archiveDate.value || today();
            return [offsetDay(anchor, -2), anchor];
        }

        function syncShortcutHighlight() {
            const [from, to] = presetRange();
            shortcut.setAttribute('aria-pressed', String(startDate.value === from && endDate.value === to));
        }

        function applyPresetRange() {
            const [from, to] = presetRange();
            startDate.value = from;
            endDate.value = to;
            syncShortcutHighlight();
        }

        const viewKey = `${prefix}:selected-view`;
        const liveMonthKey = `${prefix}:performance-month`;
        const liveLogKey = `${prefix}:performance-log`;
        const jobView = (job) => job.type === 'performance' ? 'performance' : 'products';
        const views = {
            products: { tab: get('productTab'), panel: get('productPanel'), feedback: get('productFeedback') },
            performance: { tab: get('liveTab'), panel: get('livePanel'), feedback: get('liveFeedback') }
        };
        const statusByView = {};
        let liveLogs = [];
        try {
            const logs = JSON.parse(sessionStorage.getItem(liveLogKey) || '[]');
            if (Array.isArray(logs)) liveLogs = logs.slice(-30);
        } catch {}
        let view = resumed ? jobView(resumed) : GM_getValue(viewKey, 'products');
        if (!Object.hasOwn(views, view)) view = 'products';

        function renderLiveRange() {
            get('liveRangeLabel').textContent = liveStart.value && liveEnd.value
                ? `${liveStart.value} 至 ${liveEnd.value}` : '选择日期';
        }

        function applyLiveRange(range) {
            liveStart.value = range?.startDate || '';
            liveEnd.value = range?.endDate || '';
            renderLiveRange();
        }

        const todayStr = today();
        const resumedLive = resumed?.type === 'performance';
        const productJob = resumedLive ? null : resumed;
        archiveDate.max = todayStr;
        archiveDate.value = productJob?.date || todayStr;
        startDate.max = endDate.max = archiveDate.value;
        const [defaultStart, defaultEnd] = presetRange();
        startDate.value = productJob ? (productJob.startDate || archiveDate.value) : defaultStart;
        endDate.value = productJob?.endDate || defaultEnd;
        concurrency.value = productJob ? (productJob.concurrency || 1) : preferredConcurrency;
        audienceScope.value = productJob?.audienceScope === 'groups' ? 'groups' : 'full';
        syncShortcutHighlight();

        const currentMonth = todayStr.slice(0, 7);
        const resumedRange = resumedLive ? jobRange(resumed) : null;
        const preferredMonth = resumedRange?.startDate?.slice(0, 7) || GM_getValue(liveMonthKey, currentMonth);
        liveMonth.max = currentMonth;
        liveMonth.value = livePerformanceMonthRange(preferredMonth, todayStr) ? preferredMonth : currentMonth;
        liveStart.max = liveEnd.max = todayStr;
        const defaultLiveRange = livePerformanceMonthRange(liveMonth.value, todayStr);
        applyLiveRange(resumedRange || defaultLiveRange);
        if (resumedRange && (resumedRange.startDate !== defaultLiveRange.startDate || resumedRange.endDate !== defaultLiveRange.endDate)) {
            get('liveRangeOptions').open = true;
        }
        liveEnabled.checked = resumedLive;

        function configuration() {
            return {
                concurrency: Math.max(1, Math.min(10, Number(concurrency.value) || defaultConcurrency)),
                accounts: { ...defaultAccounts }
            };
        }

        function saveConfiguration(settings = configuration()) {
            preferredConcurrency = settings.concurrency;
            GM_setValue(settingsKey, { ...settings, concurrencyDefault: defaultConcurrency });
        }

        function fitPanel() {
            panel.toggleAttribute('data-collecting', Boolean(document.getElementById('w-assistant-collection-status')));
        }

        function setOpen(open) {
            panel.hidden = !open;
            toggle.setAttribute('aria-expanded', String(open));
            if (open) {
                fitPanel();
                applySavedPos(panel, GM_getValue(`${posKey}:panel`, null));
            }
        }

        function selectedArchives() {
            const day = archiveDate.value || today();
            const { accounts } = configuration();
            return shops.map((shop) => ({
                shop,
                materials: GM_getValue(archiveKey('materials', shop, day), null),
                ranking: GM_getValue(archiveKey('products', shop, day, accounts[shop]), null),
                associations: GM_getValue(archiveKey('associations', shop, day), null)
            }));
        }

        function textNode(tag, content, parent) {
            const element = document.createElement(tag);
            element.textContent = String(content ?? '').replaceAll('\u00B7', ' ');
            parent.append(element);
            return element;
        }

        function renderLiveVault() {
            const vault = get('liveResults');
            const reports = new Map();
            const keyPrefix = `["${prefix}","performance",`;
            const exactRange = report => report.startDate === liveStart.value && report.endDate === liveEnd.value;
            if (liveMonth.value) {
                for (const key of GM_listValues()) {
                    if (!key.startsWith(keyPrefix)) continue;
                    let shop, archiveDay;
                    try { [, , shop, archiveDay] = JSON.parse(key); } catch { continue; }
                    if (!shops.includes(shop)) continue;
                    const report = GM_getValue(key, null);
                    if (!Array.isArray(report?.rows) || typeof report.startDate !== 'string'
                        || report.startDate.slice(0, 7) !== liveMonth.value) continue;
                    const previous = reports.get(shop)?.report;
                    if (!previous || (exactRange(report) && !exactRange(previous))
                        || (exactRange(report) === exactRange(previous) && (report.collectedAt || '') > (previous.collectedAt || ''))) {
                        reports.set(shop, { key, shop, archiveDay, report });
                    }
                }
            }
            liveReports = reports;
            get('liveArchiveCount').textContent = `${reports.size} / ${shops.length}`;
            updateLiveSyncButton();
            vault.replaceChildren();
            for (const shop of shops) {
                const entry = reports.get(shop);
                const report = entry?.report;
                const row = textNode('article', '', vault);
                row.className = 'live-file-row';
                if (report) row.setAttribute('data-ready', 'true');
                const meta = textNode('div', '', row);
                meta.className = 'live-file-meta';
                const name = textNode('h3', shop, meta);
                name.className = 'live-file-name';
                const detail = report ? `${report.rows.length} 条小时明细 ${report.startDate} 至 ${report.endDate}` : '未生成明细';
                const detailLine = textNode('p', detail, meta);
                detailLine.className = 'live-file-detail';
                if (report) {
                    const { syncedAt, syncError } = livePerformanceSyncState(entry.key, report);
                    const label = textNode('span', syncError ? '同步失败' : syncedAt ? '已同步' : '待同步', detailLine);
                    label.className = 'live-sync-state';
                    label.dataset.state = syncError ? 'error' : syncedAt ? 'synced' : 'pending';
                    if (syncError) label.title = syncError;
                }
                const actions = textNode('div', '', row);
                actions.className = 'live-file-actions';
                const button = textNode('button', '下载明细', actions);
                button.type = 'button';
                button.className = 'export-btn';
                button.setAttribute('aria-label', `下载明细 ${shop}`);
                button.disabled = !report;
                if (!report) continue;
                button.onclick = () => {
                    const download = document.createElement('a');
                    const csv = new Blob([livePerformanceCsv(report.rows)], { type: 'text/csv;charset=utf-8' });
                    download.href = URL.createObjectURL(csv);
                    download.download = `${shop}_${report.startDate}_至_${report.endDate}.csv`;
                    download.click();
                    setTimeout(() => URL.revokeObjectURL(download.href), 1000);
                };
            }
        }

        function renderLiveLog() {
            const log = get('liveLog');
            log.replaceChildren();
            for (const { message, error } of liveLogs) {
                const line = textNode('li', message, log);
                if (error) line.setAttribute('data-level', 'error');
            }
            get('liveLogCount').textContent = `${liveLogs.length} 条`;
        }

        renderArchive = () => {
            if (view === 'performance') return renderLiveVault();
            const reports = selectedArchives();
            results.replaceChildren();
            get('export').disabled = !reports.some((report) => report.materials || report.ranking || report.associations);
            get('sync').disabled = syncing || Boolean(readJob()) || get('export').disabled;
            for (const { shop, materials, ranking, associations } of reports) {
                const article = textNode('article', '', results);
                const head = textNode('div', '', article);
                head.className = 'article-head';
                textNode('h3', shop, head);
                const hasArchive = Boolean(materials || ranking || associations);
                const badge = textNode('span', hasArchive ? '已归档' : '暂无归档', head);
                badge.className = 'badge';
                if (hasArchive) badge.setAttribute('data-active', '');
                if (materials) {
                    const period = materials.startDate ? ` ${materials.startDate} 至 ${materials.endDate}` : '';
                    const count = materials.rowCount ?? (materials.rows ?? materials.items ?? []).length;
                    textNode('p', `已采集素材 ${count} 条${period}`, article).className = 'metric-line';
                }
                if (Array.isArray(ranking?.listPages) || ranking?.synced) {
                    textNode('p', `已归档 ${ranking.plansChecked} 个计划 ${ranking.productCount} 件关联商品`, article).className = 'metric-line';
                } else if (ranking) {
                    const rankingStatus = ranking.attributionIssues?.length
                        ? `${ranking.attributionIssues.length} 个计划的商品消耗待归属`
                        : `已全部归档 ${ranking.products.length} 件`;
                    const line = textNode('p', `核对 ${ranking.plansChecked} 个计划 找到 ${ranking.productCount} 件商品 ${rankingStatus}`, article);
                    line.className = 'metric-line';
                    const rows = textNode('ol', '', article);
                    rows.className = 'ranking-list';
                    for (const product of ranking.products.slice(0, 5)) {
                        const li = textNode('li', '', rows);
                        const row = textNode('div', '', li);
                        row.className = 'ranking-row';
                        const name = textNode('span', product.name, row);
                        name.className = 'ranking-name';
                        name.title = name.textContent;
                        const spend = textNode('span', `¥${currency.format(product.spendCents / 100)}`, row);
                        spend.className = 'ranking-spend';
                    }
                }
                if (associations) textNode('p', `关联商品明细 ${associations.itemCount ?? (associations.items ?? []).length} 份`, article);
            }
        };

        function renderProgress(active, message = '', isError = false) {
            const card = get('progressCard');
            const titleEl = get('progressTitle');
            const badgeEl = get('progressBadge');
            const pctEl = get('progressPct');
            const trackEl = get('progressTrack');
            const fillEl = get('progressFill');
            const shopsEl = get('progressShops');
            const job = active || lastJobSnapshot;
            const completed = !active && Boolean(lastJobSnapshot) && !isError && /完成/.test(message);
            if (!job || (!active && !completed)) {
                card.hidden = true;
                return;
            }
            card.hidden = false;
            const list = job.shops?.length ? job.shops : shops;
            const totalShops = list.length;
            const batch = job.type === 'batch';
            const typeLabel = job.type === 'performance' ? '采集直播业绩' : batch ? '一键采集三店' :
                job.type === 'materials' ? '采集所选素材' : '查询并归档消耗';
            const state = completed ? 'done' : job.paused ? 'paused' : 'running';
            const doneShops = completed ? totalShops : Math.min(job.shopIndex || 0, totalShops);

            let sub = 0;
            let detailText = '';
            const [, materialLabel, materialDone, materialTotal] = lastProgressDetail.match(/(素材人群|素材)\s+(\d+)\/(\d+)/) ?? [];
            const isAudience = materialLabel === '素材人群';
            const materialProgress = Number(materialTotal) > 0
                ? (isAudience ? 0.3 : 0) + (isAudience ? 0.7 : 0.3) * Math.min(1, Number(materialDone) / Number(materialTotal))
                : 0;
            const planMatch = lastProgressDetail.match(/核对计划\s+(\d+)\/(\d+)/);
            if (!completed) {
                const order = job.phaseOrder || ['materials', 'products'];
                const isSecond = batch && job.phase === order[1];
                if (job.type === 'performance') {
                    const liveMatch = lastProgressDetail.match(/直播业绩\s+(\d+)\/(\d+)\s+天/);
                    if (liveMatch && Number(liveMatch[2]) > 0) {
                        sub = Number(liveMatch[1]) / Number(liveMatch[2]);
                        detailText = `${liveMatch[1]}/${liveMatch[2]} 天`;
                    } else {
                        detailText = '定位直播计划';
                    }
                } else if (batch) {
                    if (job.phase === 'products') {
                        const base = isSecond ? 0.45 : 0.05;
                        const span = 0.40;
                        if (job.productCollectedAt && isSecond) {
                            sub = 0.90;
                            detailText = '乘方计划 同步后台';
                        } else if (planMatch && Number(planMatch[2]) > 0) {
                            sub = base + span * (Number(planMatch[1]) / Number(planMatch[2]));
                            detailText = `乘方计划 ${planMatch[1]}/${planMatch[2]}`;
                        } else {
                            sub = base;
                            detailText = '乘方商品计划';
                        }
                    } else {
                        const base = isSecond ? 0.45 : 0.05;
                        const span = 0.40;
                        if (materialLabel && Number(materialTotal) > 0) {
                            sub = base + span * materialProgress;
                            detailText = `${isAudience ? materialLabel : '推商品素材'} ${materialDone}/${materialTotal}`;
                        } else {
                            sub = base;
                            detailText = '推商品素材';
                        }
                    }
                } else if (materialLabel && Number(materialTotal) > 0) {
                    sub = 0.08 + 0.88 * materialProgress;
                    detailText = `${materialLabel} ${materialDone}/${materialTotal}`;
                } else if (planMatch && Number(planMatch[2]) > 0) {
                    sub = 0.08 + 0.88 * (Number(planMatch[1]) / Number(planMatch[2]));
                    detailText = `计划 ${planMatch[1]}/${planMatch[2]}`;
                } else {
                    sub = 0.08;
                    detailText = job.type === 'materials' ? '采集中' : '核对计划中';
                }
            }
            const pct = completed
                ? 100
                : Math.max(4, Math.min(99, Math.round(((doneShops + sub) / Math.max(1, totalShops)) * 100)));

            titleEl.textContent = `${typeLabel} 店铺 ${Math.min(doneShops + (completed ? 0 : 1), totalShops)}/${totalShops}`;
            badgeEl.textContent = state === 'done' ? '已完成' : state === 'paused' ? '已暂停' : '采集中';
            badgeEl.toggleAttribute('data-active', state === 'done');
            pctEl.textContent = `${pct}%`;
            pctEl.setAttribute('data-state', state);
            trackEl.setAttribute('aria-valuenow', String(pct));
            fillEl.style.width = `${pct}%`;
            fillEl.setAttribute('data-state', state);

            shopsEl.replaceChildren();
            list.forEach((shopName, idx) => {
                const row = textNode('div', '', shopsEl);
                row.className = 'progress-shop';
                const rowState = completed || idx < doneShops
                    ? 'done'
                    : idx === doneShops
                        ? (state === 'paused' ? 'paused' : 'active')
                        : 'pending';
                row.setAttribute('data-state', rowState);
                const left = textNode('div', '', row);
                left.className = 'progress-shop-left';
                textNode('span', '', left).className = 'progress-shop-dot';
                const nameEl = textNode('span', shopName, left);
                nameEl.className = 'progress-shop-name';
                const rightText = rowState === 'done'
                    ? '已完成'
                    : rowState === 'paused'
                        ? `已暂停 ${detailText}`
                        : rowState === 'active'
                            ? detailText
                            : '等待中';
                textNode('span', rightText, row).className = 'progress-shop-detail';
            });
        }

        let toastTimer = null;
        showToast = (message) => {
            const toast = get('qcToast');
            const text = get('qcToastText');
            if (!toast || !text) return;
            text.textContent = message;
            toast.dataset.visible = 'true';
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => { toast.dataset.visible = 'false'; }, 4500);
        };

        function updateLiveSyncButton(active = readJob()) {
            get('liveSync').disabled = syncing || Boolean(active && !active.paused) || !liveReports.size;
        }

        function qianchuanCollectionStatus(job) {
            if (!job || job.shopIndex >= job.shops.length) return null;
            const index = job.shopIndex ?? 0;
            const shop = job.shops[index];
            const position = `${index + 1}/${job.shops.length}`;
            const task = job.type === 'performance' ? '直播业绩' : '千川商品';
            const detail = job.paused ? job.error : lastProgressDetail;
            return {
                title: `${task} ${position} 店`,
                message: (detail || shop).replace(`${shop} ${position}`, shop),
                state: job.paused ? 'paused' : 'running'
            };
        }

        function renderViewStatus(active = readJob()) {
            renderCollectionStatus(qianchuanCollectionStatus(active));
            if (!panel.hidden) fitPanel();
            const activeView = active ? jobView(active) : null;
            const otherJob = active && activeView !== view;
            const { message = '', error = false } = statusByView[view] || {};
            status.textContent = otherJob ? `${views[activeView].tab.textContent}${active.paused ? '任务已暂停' : '正在采集'}` : message;
            status.toggleAttribute('data-error', otherJob ? Boolean(active.paused) : error);
            const busy = syncing || Boolean(active);
            const productRunning = activeView === 'products';
            if (wasProductRunning && !productRunning) {
                audienceScope.value = 'full';
                concurrency.value = preferredConcurrency;
            }
            wasProductRunning = productRunning;
            controls.disabled = busy;
            liveEnabled.disabled = busy;
            liveMonth.disabled = liveStart.disabled = liveEnd.disabled = busy;
            get('performance').disabled = busy || !liveEnabled.checked;
            get('sync').disabled = controls.disabled || get('export').disabled;
            updateLiveSyncButton(active);
            get('clearCache').disabled = syncing;
            get('liveClearCache').disabled = syncing;
            get('stop').hidden = !active;
            get('resume').hidden = !active?.paused;
            get('resume').disabled = syncing;
            get('jobActions').hidden = !active;
            if (!otherJob && (active || (lastJobSnapshot && jobView(lastJobSnapshot) === view))) {
                renderProgress(active, message, error);
            } else {
                get('progressCard').hidden = true;
            }
            get('collectionFeedback').hidden = !active && !status.textContent && get('progressCard').hidden;
        }

        showStatus = (message, error = false, targetView) => {
            const active = readJob();
            const statusMessage = message.replaceAll('\u00B7', ' ');
            const owner = targetView || (active ? jobView(active) : view);
            statusByView[owner] = { message: statusMessage, error };
            const lastLog = liveLogs.at(-1);
            if (owner === 'performance' && statusMessage && lastLog?.message !== statusMessage) {
                liveLogs = [...liveLogs.slice(-29), { message: statusMessage, error }];
                sessionStorage.setItem(liveLogKey, JSON.stringify(liveLogs));
                if (view === 'performance') renderLiveLog();
            }
            if (active) {
                lastJobSnapshot = { ...active, shops: [...(active.shops || shops)] };
                if (statusMessage) lastProgressDetail = statusMessage;
            }
            renderViewStatus(active);
        };

        function selectView(nextView, remember = false) {
            view = nextView;
            const feedback = get('collectionFeedback');
            const slot = views[view].feedback;
            if (feedback.parentElement !== slot) slot.append(feedback);
            for (const [name, { tab, panel: tabPanel }] of Object.entries(views)) {
                const active = name === view;
                tab.setAttribute('aria-selected', String(active));
                tab.tabIndex = active ? 0 : -1;
                tabPanel.hidden = !active;
            }
            if (view === 'performance') renderLiveLog();
            if (remember) GM_setValue(viewKey, view);
            renderArchive();
            renderViewStatus();
        }

        for (const [name, { tab }] of Object.entries(views)) {
            tab.onclick = () => selectView(name, true);
            tab.onkeydown = (event) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === 'Home' ? 'products' : event.key === 'End' ? 'performance' :
                    name === 'products' ? 'performance' : 'products';
                selectView(next, true);
                views[next].tab.focus();
            };
        }

        async function resume(job) {
            setOpen(true);
            try {
                await run(job);
            } catch (error) {
                if (readJob()?.id !== job.id) return;
                sessionStorage.removeItem(jobKey);
                showStatus(`${job.shops[job.shopIndex] || ''} ${error.message}`, true, jobView(job));
                pruneOldArchives();
        renderArchive();
            }
        }

        function start(type, launch = resume) {
            if (syncing) return '正在同步归档，请稍后重试';
            if (readJob()) return '已有千川采集任务，请先继续或停止现有任务';
            const isLive = type === 'performance';
            const fromDate = isLive ? liveStart.value : startDate.value;
            const toDate = isLive ? liveEnd.value : endDate.value;
            if (isLive) {
                if (!liveEnabled.checked) return '请先在油猴直播业绩页面启用自动化总控';
                if (!liveMonth.reportValidity()) return '请选择有效的业绩月份';
                const days = (Date.parse(toDate) - Date.parse(fromDate)) / 86400000 + 1;
                if (!fromDate || !toDate || liveCalendarDay(fromDate) !== fromDate || liveCalendarDay(toDate) !== toDate ||
                    !Number.isInteger(days) || days < 1 || days > 32 || toDate > today()) {
                    get('liveRangeOptions').open = true;
                    showStatus('请选择截至今天的有效日期，最多 32 天', true, 'performance');
                    return '请选择截至今天的有效日期，最多 32 天';
                }
                ensureCapture();
                liveLogs = [];
                sessionStorage.removeItem(liveLogKey);
                renderLiveLog();
            } else if (!archiveDate.reportValidity() || !startDate.reportValidity() || !endDate.reportValidity() || !concurrency.reportValidity()) {
                return '请检查商品统计中的归档日期、采集区间和并发数';
            }
            if (fromDate > toDate) {
                showStatus('开始日期不能晚于结束日期', true);
                startDate.focus();
                return '开始日期不能晚于结束日期';
            }
            pruneOldArchives();
            const settings = configuration();
            if (!isLive) saveConfiguration(settings);
            const selectedShop = currentShop();
            const current = isLive && selectedShop === 'chikoku女鞋旗舰店-6'
                ? 'chikoku女鞋旗舰店' : selectedShop;
            const order = shops.includes(current) ? [current, ...shops.filter((shop) => shop !== current)] : shops;
            const archiveDay = isLive ? fromDate : archiveDate.value || today();
            const phaseOrder = location.pathname.startsWith(productPage)
                ? ['products', 'materials']
                : ['materials', 'products'];
            const job = {
                id: crypto.randomUUID(), type, cacheGeneration: cacheGeneration(),
                startDate: fromDate, endDate: toDate, date: archiveDay,
                ...(isLive ? { performancePeriod: toDate } : { audienceScope: audienceScope.value === 'groups' ? 'groups' : 'full' }),
                phaseOrder,
                ...settings, shops: order, shopIndex: 0, prepared: '', errors: []
            };
            if (type === 'batch') resetBatchShop(job);
            lastJobSnapshot = null;
            lastProgressDetail = '';
            writeJob(job);
            pruneOldArchives();
            renderArchive();
            void launch(job);
        }

        shortcut.onclick = applyPresetRange;
        archiveDate.onchange = () => {
            startDate.max = endDate.max = archiveDate.value || today();
            applyPresetRange();
            renderArchive();
        };
        for (const input of [startDate, endDate, concurrency]) {
            input.onchange = () => {
                if (concurrency.validity.valid) saveConfiguration();
                syncShortcutHighlight();
            };
        }

        get('batch').onclick = () => start('batch');
        get('performance').onclick = () => start('performance');
        liveEnabled.onchange = () => renderViewStatus();
        liveMonth.onchange = () => {
            const range = livePerformanceMonthRange(liveMonth.value, today());
            applyLiveRange(range);
            if (range) GM_setValue(liveMonthKey, liveMonth.value);
            delete statusByView.performance;
            if (lastJobSnapshot?.type === 'performance' && !readJob()) lastJobSnapshot = null;
            renderArchive();
            renderViewStatus();
        };
        liveStart.onchange = liveEnd.onchange = () => {
            if (liveCalendarDay(liveStart.value) && liveStart.value <= today()) {
                liveMonth.value = liveStart.value.slice(0, 7);
                GM_setValue(liveMonthKey, liveMonth.value);
            }
            renderLiveRange();
            renderArchive();
        };
        function resumePaused(launch = resume) {
            const job = readJob();
            if (syncing) return '正在同步归档，请稍后重试';
            if (!job?.paused) return '当前没有已暂停的千川任务';
            lastProgressDetail = '';
            job.paused = false;
            job.error = '';
            writeJob(job);
            selectView(jobView(job));
            void launch(job);
        }
        function stopJob() {
            const job = readJob();
            if (!job) return '当前没有运行中的千川任务';
            lastJobSnapshot = null;
            lastProgressDetail = '';
            livePerformanceAbort?.abort();
            sessionStorage.removeItem(jobKey);
            showStatus('已停止采集', false, jobView(job));
        }
        get('resume').onclick = () => resumePaused();
        get('stop').onclick = stopJob;

        function dashboardJob(type, message) {
            let task;
            const prepare = job => { task = job; };
            const error = type === 'resume' ? resumePaused(prepare) : start(type, prepare);
            if (error) throw new Error(error);
            if (!task || readJob()?.id !== task.id) throw new Error('任务状态已变化，请重试');
            selectView(jobView(task));
            // Starting a shop job can navigate immediately. Let the acknowledgement leave this document first.
            return { message, afterReport: () => {
                const job = readJob();
                if (job?.id === task.id && !job.paused) void resume(job);
            } };
        }

        startCollectionCommands({
            kind: 'qianchuan', active: () => window.location.origin === origin && window.self === window.top,
            label: () => currentShop() || (account() ? `千川账户 ${account()}` : '千川采集页'),
            handlers: {
                'qianchuan.products.start': () => dashboardJob('batch', '已启动三店商品采集'),
                'qianchuan.live.start': () => dashboardJob('performance', '已启动三店直播业绩采集'),
                'qianchuan.job.resume': () => dashboardJob('resume', '已继续千川采集任务'),
                'qianchuan.job.stop': () => {
                    const error = stopJob();
                    if (error) throw new Error(error);
                    return { message: '已停止千川采集任务' };
                }
            }
        });

        function resetCacheView(message, error = false) {
            lastJobSnapshot = null;
            lastProgressDetail = '';
            delete statusByView.products;
            delete statusByView.performance;
            liveLogs = [];
            sessionStorage.removeItem(liveLogKey);
            renderLiveLog();
            pruneOldArchives();
            renderArchive();
            showStatus(message, error);
        }

        function confirmClearCache() {
            if (syncing) return;
            if (!window.confirm('清除所有千川本地归档和采集进度？已同步到后台的数据和脚本设置会保留。')) return;
            try {
                const removed = clearQianchuanCache();
                resetCacheView(`已清除 ${removed} 份千川本地归档，采集进度已重置`);
            } catch (error) {
                resetCacheView(`清除千川缓存失败 ${error.message}`, true);
            }
        }

        get('clearCache').onclick = confirmClearCache;
        get('liveClearCache').onclick = confirmClearCache;
        if (typeof GM_addValueChangeListener === 'function') {
            GM_addValueChangeListener(cacheGenerationKey, (_key, _before, generation, remote) => {
                if (remote && typeof generation === 'string' && !generation.endsWith(':clearing') && !readJob()) {
                    records.length = 0;
                    resetCacheView('千川本地缓存已更新');
                }
            });
        }

        get('liveSync').onclick = async () => {
            const active = readJob();
            if (syncing || (active && !active.paused) || !liveReports.size) return;
            const entries = [...liveReports.values()];
            const generation = cacheGeneration();
            const errors = [];
            let sent = 0;
            syncing = true;
            get('liveSync').textContent = '同步中…';
            showStatus('正在同步直播小时明细', false, 'performance');
            try {
                for (const { key, shop, archiveDay, report } of entries) {
                    if (generation !== cacheGeneration()) return;
                    try {
                        const result = await syncLivePerformanceArchive(key, shop, archiveDay, report);
                        if (result === 'synced') sent++;
                        else errors.push(`${shop} 归档版本已更新`);
                    } catch (error) {
                        errors.push(`${shop} ${error.message}`);
                    }
                }
            } finally {
                syncing = false;
                get('liveSync').textContent = '同步到后台';
                if (generation === cacheGeneration()) {
                    renderArchive();
                    showStatus([`直播业绩已同步 ${sent}/${entries.length} 家店铺`, ...errors].join('，'), errors.length > 0, 'performance');
                } else {
                    resetCacheView('千川本地缓存已更新');
                }
            }
        };

        get('sync').onclick = async () => {
            if (syncing || readJob()) return;
            const selected = archiveDate.value || today();
            const generation = cacheGeneration();
            const reports = selectedArchives();
            const errors = [];
            syncing = true;
            showStatus('正在同步本日归档', false, 'products');
            try {
                for (const { shop, materials, ranking, associations } of reports) {
                    const snapshots = [
                        ['materials', selected, materials],
                        ['products', selected, ranking],
                        ['associations', selected, associations]
                    ];
                    for (const [kind, day, archive] of snapshots) {
                        if (generation !== cacheGeneration()) return;
                        if (!archive) continue;
                        try {
                            await syncSnapshot(shop, day, kind, archive);
                            const key = archiveKey(kind, shop, day, kind === 'products' ? (configuration().accounts[shop] || '') : '');
                            GM_setValue(key, compactSyncedArchive(kind, archive));
                        } catch (error) {
                            errors.push(`${shop} ${day} ${error.message}`);
                        }
                    }
                }
            } finally {
                syncing = false;
                if (generation === cacheGeneration()) {
                    showStatus(errors.length ? errors.join('；') : '后台同步完成', errors.length > 0, 'products');
                } else {
                    resetCacheView('千川本地缓存已更新');
                }
            }
        };
        get('export').onclick = () => {
            const download = document.createElement('a');
            const blob = new Blob([JSON.stringify(selectedArchives(), null, 2)], { type: 'application/json' });
            download.href = URL.createObjectURL(blob);
            download.download = `w-小助手-千川商品统计-${archiveDate.value || today()}.json`;
            download.click();
            setTimeout(() => URL.revokeObjectURL(download.href), 1000);
        };
        let toggleDragged = false;
        const posKey = 'qianchuanPanelPos';
        function applySavedPos(targetEl, pos) {
            if (!pos || !Number.isFinite(pos.left) || !Number.isFinite(pos.top)) return;
            const rect = targetEl.getBoundingClientRect();
            const w = rect.width || (targetEl === panel ? 420 : 120);
            const h = rect.height || (targetEl === panel ? 420 : 38);
            const maxL = Math.max(8, window.innerWidth - w - 8);
            const maxT = Math.max(8, window.innerHeight - h - 8);
            targetEl.style.left = `${Math.max(8, Math.min(maxL, pos.left))}px`;
            targetEl.style.top = `${Math.max(8, Math.min(maxT, pos.top))}px`;
            targetEl.style.right = 'auto';
            targetEl.style.bottom = 'auto';
        }
        function makeDraggable(handle, targetEl, key, onDrag) {
            if (!handle || !targetEl) return;
            let startX = 0, startY = 0, origLeft = 0, origTop = 0, moved = false, dragging = false;
            handle.addEventListener('pointerdown', (e) => {
                if (e.button !== 0) return;
                const control = e.target.closest('button,input,a');
                if (control && control !== handle) return;
                dragging = true;
                moved = false;
                const rect = targetEl.getBoundingClientRect();
                startX = e.clientX;
                startY = e.clientY;
                origLeft = rect.left;
                origTop = rect.top;
                handle.setPointerCapture?.(e.pointerId);
            });
            handle.addEventListener('pointermove', (e) => {
                if (!dragging) return;
                const dx = e.clientX - startX;
                const dy = e.clientY - startY;
                if (!moved && Math.hypot(dx, dy) < 4) return;
                moved = true;
                onDrag?.(true);
                applySavedPos(targetEl, { left: origLeft + dx, top: origTop + dy });
            });
            const end = (e) => {
                if (!dragging) return;
                dragging = false;
                handle.releasePointerCapture?.(e.pointerId);
                if (moved) {
                    const rect = targetEl.getBoundingClientRect();
                    GM_setValue(`${posKey}:${key}`, { left: rect.left, top: rect.top });
                    setTimeout(() => onDrag?.(false), 0);
                }
            };
            handle.addEventListener('pointerup', end);
            handle.addEventListener('pointercancel', end);
        }
        makeDraggable(root.querySelector('header'), panel, 'panel');
        makeDraggable(toggle, host, 'toggle', (v) => { toggleDragged = v; });
        applySavedPos(host, GM_getValue(`${posKey}:toggle`, null));
        window.addEventListener('resize', () => {
            if (!panel.hidden) applySavedPos(panel, GM_getValue(`${posKey}:panel`, null));
            applySavedPos(host, GM_getValue(`${posKey}:toggle`, null));
        });

        toggle.onclick = () => {
            if (toggleDragged) return;
            setOpen(panel.hidden);
            if (!panel.hidden) applySavedPos(panel, GM_getValue(`${posKey}:panel`, null));
        };
        get('close').onclick = () => { setOpen(false); toggle.focus(); };
        if (typeof GM_registerMenuCommand === 'function') {
            GM_registerMenuCommand('打开千川采集', () => setOpen(true));
            GM_registerMenuCommand('清除千川缓存', () => {
                setOpen(true);
                confirmClearCache();
            });
        }
        pruneOldArchives();
        selectView(view);
        if (resumed?.paused) {
            setOpen(true);
            showStatus(`任务已暂停 ${resumed.error}`, true);
        } else if (resumed) {
            void resume(resumed);
        }
    }

    let captureInstalled = false;
    function ensureCapture() {
        if (captureInstalled) return;
        captureInstalled = true;
        installCapture();
    }

    if ([materialPage, productPage, '/uni-prom/overall', '/uni-prom/detail', '/overall-prom/detail']
        .includes(location.pathname.replace(/\/$/, '')) || readJob()?.type === 'performance') ensureCapture();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountPanel, { once: true });
    else mountPanel();
    setTimeout(mountPanel, 1000);
})();
