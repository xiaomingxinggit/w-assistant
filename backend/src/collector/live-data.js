const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { CompassParser, sanitizeText } = require('./live-parser');

const origin = 'https://compass.jinritemai.com';
const roomKeys = ['room_id', 'roomId', 'live_room_id'];
const routes = new Map([
    ['core_data', CompassParser.parseCoreData],
    ['live_base_info', CompassParser.parseLiveBaseInfo],
    ['product_list', CompassParser.parseProductList],
    ['product_explain_detail', CompassParser.parseProductExplainDetail],
    ['professional/comment', CompassParser.parseComments],
    ['comment_cluster', CompassParser.parseCommentCluster]
]);
const coreFields = {
    gpm: 'gpm_amount_yuan',
    watch_pay_ucnt_ratio: 'watch_pay_ucnt_ratio',
    avg_watch_duration: 'avg_watch_duration_seconds',
    stat_cost: 'ad_cost_yuan',
    old_fans_pay_ucnt_ratio: 'old_fans_pay_ucnt_ratio',
    interact_watch_ucnt_ratio: 'interact_watch_ucnt_ratio',
    follow_anchor_watch_ucnt_ratio: 'follow_anchor_watch_ucnt_ratio',
    real_refund_amt_ratio: 'real_refund_amt_ratio'
};
const productFields = ['pay_amt', 'product_show_ucnt', 'product_click_ucnt',
    'product_show_click_ucnt_ratio', 'product_click_pay_ucnt_ratio', 'gpm'];

function exactSelection(selected, fields) {
    return selected.length === fields.length && fields.every(field => selected.includes(field));
}

function matchesPreset(event) {
    if (event.eventType === 'CORE_METRICS') {
        return exactSelection(event.indexSelected, Object.keys(coreFields))
            && Object.values(coreFields).every(key => Number.isFinite(event[key]));
    }
    if (event.eventType === 'PRODUCT_LIST') {
        return exactSelection(event.indexSelected, productFields)
            && event.sort.field === 'pay_amt' && event.sort.order === 'desc'
            && event.products.every(item => item.productId && Number.isFinite(item.product_pay_amount_yuan));
    }
    return true;
}

function roomIds(object) {
    return roomKeys.flatMap(key => object instanceof URLSearchParams ? object.getAll(key) :
        object?.[key] == null ? [] : [String(object[key])]);
}

function isRoomPage(url, roomId) {
    return url.origin === origin && url.pathname === '/screen/live/shop'
        && url.searchParams.get('live_room_id') === roomId && roomIds(url.searchParams).length === 1;
}

function listenLiveData(page, { role, roomId, shop, onEvent, onError }) {
    if (!['metrics', 'products'].includes(role) || !/^[1-9]\d{0,29}$/.test(roomId)) throw new Error('监控页面配置无效');
    const productsOnly = role === 'products';
    const startedAt = new Date().toISOString();
    const last = new Map();
    let requests = new WeakMap();
    let shopName = sanitizeText(shop);
    let sequence = 0;
    let reports = 0;
    let configured = false;

    function inRoom() {
        if (!page.url().startsWith(origin + '/')) return false;
        return isRoomPage(new URL(page.url()), roomId);
    }

    function navigate(frame) {
        if (frame !== page.mainFrame()) return;
        // 相同房间刷新后，旧文档已发出但尚未读完的响应也要作废。
        requests = new WeakMap();
        configured = false;
        last.clear();
    }

    function track(request) {
        if (!request.url().startsWith(origin + '/')) return;
        const url = new URL(request.url());
        const name = url.pathname.match(/\/live_screen\/(.+?)\/?$/)?.[1];
        if (!routes.has(name) || !inRoom()) return;
        if (name !== 'live_base_info' && productsOnly !== (name === 'product_list')) return;
        const ids = roomIds(url.searchParams);
        if (request.method() === 'POST') {
            try { ids.push(...roomIds(request.postDataJSON())); } catch { return; }
        }
        if (ids.some(id => id !== roomId)) return;
        requests.set(request, { name, order: ++sequence, hasRoom: ids.length > 0 });
    }

    async function receive(response) {
        const request = response.request();
        const match = requests.get(request);
        if (!match || !response.ok()) return;
        requests.delete(request);
        const { name, order, hasRoom } = match;
        const source = requests;
        const now = Date.now();
        let json;
        try {
            if (response.frame() !== page.mainFrame()) return;
            json = await response.json();
        } catch {
            return;
        }
        if (source !== requests || !inRoom() || !json?.data || Number(json.st ?? json.code ?? 0) !== 0) return;
        const ids = roomIds(json.data);
        if ((!hasRoom && !ids.length) || ids.some(id => id !== roomId)) return;
        const previous = last.get(name);
        // 评论是增量，延迟到达的批次也可能包含尚未收到的消息。
        if (previous && order <= previous.order && name !== 'professional/comment') return;
        if (name === 'live_base_info') {
            const current = sanitizeText(json.data.shop_name || json.data.shop_info?.shop_name);
            if (current && shop && current !== shop) {
                stop();
                return onError('直播间与指定店铺不一致，请重新登录');
            }
            shopName ||= current || sanitizeText(json.data.nickname);
            if (productsOnly) return;
        }
        let event;
        try {
            event = routes.get(name)(response.url(), json, { roomId, shopName, observedAt: now });
        } catch {
            return;
        }
        if (!event || !matchesPreset(event)) return;
        event.roomId = roomId;
        event.shopName = shopName;
        if (previous && now - previous.now <= 250 && isDeepStrictEqual(previous.event, event)) {
            previous.order = order;
            return;
        }
        last.set(name, { order, now, event });
        const timestampIso = new Date(now).toISOString();
        if (name === 'core_data' || name === 'product_list') configured = true;
        onEvent({
            ...event, eventId: randomUUID(), timestampIso, sourceChannel: 'playwright',
            ...(productsOnly && {
                productDataObservedAtIso: timestampIso, productCollectionStartedAtIso: startedAt,
                productReportIntervalMinutes: 0, productReportSequence: ++reports, productReportTrigger: 'automatic'
            })
        });
    }

    function stop() {
        page.off('request', track);
        page.off('response', receive);
        page.off('framenavigated', navigate);
        page.off('close', stop);
        requests = new WeakMap();
        configured = false;
        last.clear();
    }

    page.on('request', track);
    page.on('response', receive);
    page.on('framenavigated', navigate);
    page.on('close', stop);
    return { ready: () => configured && inRoom(), stop };
}

module.exports = { listenLiveData, isRoomPage };
