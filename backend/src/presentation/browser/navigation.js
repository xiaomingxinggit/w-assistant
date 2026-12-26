const { BlockList, isIP } = require('node:net');

const sites = {
    shop: 'https://fxg.jinritemai.com/ffa/mshop/homepage/index',
    compass: 'https://compass.jinritemai.com/shop/live-overview',
    qianchuan: 'https://qianchuan.jinritemai.com/home'
};
const domains = ['jinritemai.com', 'douyin.com', 'oceanengine.com'];
const denied = new BlockList();
for (const [net, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]
]) denied.addSubnet(net, prefix);
for (const [net, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
    denied.addSubnet(net, prefix, 'ipv6');
}

function publicUrl(value, allowBare = false) {
    if (typeof value !== 'string' || value.length > 4096) return;
    const input = value.trim();
    if (!input || /[\\\x00-\x1f\x7f]/.test(input)) return;
    const href = allowBare && !/^[a-z][a-z0-9+.-]*:/i.test(input) ? 'https://' + input : input;
    if (!/^https:\/\/[^/]/i.test(href) || !URL.canParse(href)) return;
    const url = new URL(href);
    const host = url.hostname;
    if (url.username || url.password || url.port || host.length > 253 || !host.includes('.') || isIP(host) ||
        /\.(?:local|localhost|internal|intranet|home|lan|arpa|onion)$/i.test(host) ||
        !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return;
    return url;
}

// 独立浏览的重定向、嵌入资源和 WebSocket 也要通过同一会话的 DNS 检查。
async function allowPublicRequest(store, href, type) {
    if (href === 'about:blank' || (type !== 'mainFrame' && /^(?:blob|data):/.test(href))) return true;
    const url = publicUrl(type === 'mainFrame' ? href : href.replace(/^wss:/, 'https:'));
    if (!url) return false;
    try {
        const { endpoints } = await store.resolveHost(url.hostname);
        return endpoints.length > 0 && endpoints.every(({ address }) => isIP(address) === 4 ? !denied.check(address) :
            isIP(address) === 6 && /^[23]/.test(address) && !denied.check(address, 'ipv6'));
    } catch { return false; }
}

function accepts(href, general = false) {
    if (href === 'about:blank') return true;
    if (general) return !!publicUrl(href);
    if (!URL.canParse(href)) return false;
    const url = new URL(href);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        domains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain));
}

function allowRequest(href, type) {
    if (type === 'mainFrame') return accepts(href);
    if (href === 'about:blank' || href === 'about:srcdoc' || /^(?:blob|data):/.test(href)) return true;
    if (!URL.canParse(href)) return false;
    const url = new URL(href);
    if (url.protocol !== 'https:' && (type === 'subFrame' || url.protocol !== 'wss:')) return false;
    const host = url.hostname.replace(/\.$/, '');
    return !/(^|\.)localhost$/.test(host) && !(isIP(host) === 4 && /^(?:127|0)\./.test(host)) &&
        !['[::]', '[::1]'].includes(host) && !/^\[::ffff:7f[\da-f]{2}:/.test(host);
}

function displayUrl(href) {
    if (!URL.canParse(href) || !href.startsWith('https://')) return '';
    const url = new URL(href);
    return url.origin + url.pathname;
}

module.exports = { accepts, allowRequest, displayUrl, publicUrl, allowPublicRequest, sites };
