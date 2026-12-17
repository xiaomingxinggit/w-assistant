const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { defaultSettingsDir } = require('../storage/settings');
const { shops: availableShops } = require('./qianchuan-browser/shop');

const browsers = ['chrome', 'edge', 'firefox'];
const emptyTargets = { chrome: '', edge: '', firefox: '' };
const roomPattern = /^[1-9]\d{0,29}$/;
class LiveMonitorError extends Error {}

function parseRoom(value) {
    if (typeof value === 'string') {
        const input = value.trim();
        if (!input || roomPattern.test(input)) return input;
        if (URL.canParse(input)) {
            const url = new URL(input);
            const ids = url.searchParams.getAll('live_room_id');
            if (url.origin === 'https://compass.jinritemai.com' && url.pathname === '/screen/live/shop'
                && !url.username && !url.password && ids.length === 1 && roomPattern.test(ids[0])) return ids[0];
        }
    }
    throw new LiveMonitorError('请输入有效的罗盘直播大屏链接或房间号');
}

function settings(input) {
    const validTargets = targets => targets && typeof targets === 'object' && !Array.isArray(targets)
        && Object.keys(targets).length === browsers.length && browsers.every(id => Object.hasOwn(targets, id));
    if (typeof input?.autoStart !== 'boolean' || typeof input.products !== 'boolean'
        || !validTargets(input.rooms) || (input.shops !== undefined && !validTargets(input.shops))) {
        throw new LiveMonitorError('直播监控设置无效');
    }
    const rooms = Object.fromEntries(browsers.map(browser => [browser, parseRoom(input.rooms[browser])]));
    const ids = Object.values(rooms).filter(Boolean);
    if (new Set(ids).size !== ids.length) throw new LiveMonitorError('请为每个浏览器指定不同的直播间');
    const shops = { ...emptyTargets, ...input.shops };
    const assigned = new Set();
    for (const browser of browsers) {
        const shop = shops[browser];
        if (shop === '') continue;
        if (!availableShops.includes(shop)) throw new LiveMonitorError('请选择有效的店铺');
        if (rooms[browser]) throw new LiveMonitorError('同一浏览器不能同时指定店铺和房间号');
        if (assigned.has(shop)) throw new LiveMonitorError('请为每个浏览器指定不同的店铺');
        assigned.add(shop);
    }
    return { rooms, shops, autoStart: input.autoStart, products: input.products };
}

class LiveSettings {
    constructor(directory = defaultSettingsDir()) {
        this.file = path.join(directory, 'live-monitor.json');
        this.config = { rooms: { ...emptyTargets }, shops: { ...emptyTargets }, autoStart: false, products: true };
        this.warning = '';
    }

    async restore() {
        try {
            this.config = settings(JSON.parse(fs.readFileSync(this.file, 'utf8')));
        } catch (error) {
            if (error.code !== 'ENOENT') this.warning = '无法读取直播监控设置，请重新保存';
            return;
        }
        if (this.config.autoStart) await this.start();
    }

    save(input) {
        const next = settings(input);
        const temp = this.file + '.' + randomUUID() + '.tmp';
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
            fs.writeFileSync(temp, JSON.stringify(next) + '\n', { flag: 'wx', mode: 0o600 });
            fs.renameSync(temp, this.file);
        } finally {
            fs.rmSync(temp, { force: true });
        }
        this.config = next;
        this.warning = '';
    }
}

module.exports = { LiveSettings, LiveMonitorError, browsers, availableShops, roomPattern };
