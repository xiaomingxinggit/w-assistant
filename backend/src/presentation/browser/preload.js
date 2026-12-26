const { ipcRenderer } = require('electron');

if (window === top && location.protocol === 'https:') watch();

function watch() {
    const business = ['fxg.jinritemai.com', 'compass.jinritemai.com', 'qianchuan.jinritemai.com'].includes(location.hostname);
    const panels = ['ant', 'aurora-qc', 'arco', 'semi', 'ws-arrival'].map(prefix => '.' + prefix + '-modal');
    const modal = ['[role="dialog"][aria-modal="true"]', 'dialog[open]', ...panels].join(',');
    const layers = panels.flatMap(name => [name + '-mask', name + '-wrap', name + '-wrapper']).join(',');
    const challenge = '#captcha_container,iframe[src*="captcha" i],iframe[src*="verify" i],input[autocomplete="one-time-code"],' +
        'input[placeholder*="验证码"],[id*="captcha" i],[class*="captcha" i],[class*="geetest" i],[class*="verify-center" i],' +
        '[id*="verify_center" i],[class*="verify-slide" i],[aria-label*="滑块验证"],[title*="滑块验证"]';
    const auth = challenge + ',[class*="qrcode" i],[class*="verify" i],[class*="login" i],input[type=password]';
    const forms = 'iframe,form,input,textarea,select,[contenteditable],[role="slider"],[role="combobox"],[role=checkbox]';
    const controls = '[role=alertdialog],[role=menu],[role=listbox],[role=grid],[role=tree],[role=tablist],' +
        '.account-list-item,.qc-navigator-account,nav,table,[role=toolbar],[role=application]';
    const busy = '[aria-busy=true],[role=progressbar],[class*="loading" i],[class*="spinner" i]';
    const protectedContent = [auth, forms, controls, busy].join(',');
    const floating = 'div[class*="popup" i],section[class*="notice" i],div[class*="guide" i],aside[class*="notice" i]';
    const roots = 'html,body,main,#app,#root,[role="main"]';
    const protectedText = /验证|滑块|拼图|登录|登陆|授权|扫码|二维码|密码|安全|风险|风控|权限|实名|认证|口令|密钥|captcha|login|verify|slider|puzzle|token|password/i;
    const required = /确认|确定|是否|同意|协议|选择(?:店铺|账号|账户)|切换(?:店铺|账号|账户)|支付|提交|投放|预算|发送|保存|签署|发布|充值|绑定|confirm|submit|consent|payment/i;
    const slider = /滑块验证|滑动验证|(?:拖动|拖拽|移动|按住|滑动).{0,8}(?:滑块|拼图)|拼图.{0,5}验证|slide to verify|drag the slider/i;
    const authPage = /(?:^|[/#])(?:login|signin|oauth2?|authorize|passport|sso|captcha|verify|verification)(?:[/#?.-]|$)/i;
    const visible = element => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && element.getClientRects().length;
    const contains = (node, selector) => node.closest(selector) || node.querySelector(selector);
    const seen = new Map();

    function verifying() {
        return [...document.querySelectorAll(challenge)].some(visible) ||
            [...document.querySelectorAll(modal + ',[role=slider],[class*="puzzle" i]')].some(node =>
                visible(node) && (slider.test(node.innerText) ||
                    (node.matches(modal) && node.querySelector('[role=slider]') && node.querySelector('canvas,img'))));
    }

    function guardFor(node, kind, buttons) {
        const text = node.innerText.trim() + ' ' + (node.getAttribute('aria-label') || '');
        if (authPage.test(location.pathname + location.hash) || contains(node, auth) || protectedText.test(text)) return 'auth';
        if (contains(node, forms) || node.shadowRoot || [...node.querySelectorAll('*')].some(child => child.shadowRoot)) return 'form';
        if (contains(node, controls) || node.querySelector(roots + ',' + modal) ||
            node.parentElement.closest(modal) || required.test(text)) return 'business';
        if (contains(node, busy) || /加载中|请稍候|loading/i.test(text)) return 'loading';
        if (kind === 'mask') return 'none';
        if (!/通知|公告|引导|新功能|升级|我知道了/.test(text)) return 'unknown';
        return buttons.every(button => {
            const label = button.innerText.trim() || button.getAttribute('aria-label') || '';
            return /^(我?知道了|关闭|查看详情|查看升级指南|稍后再说|跳过|×)?$/.test(label) ||
                (label === '去删除' && text.includes('低效计划清理通知'));
        }) ? 'none' : 'business';
    }

    function freeMask(node) {
        if (!node.matches(layers) || node.childNodes.length || node.matches('[role],[tabindex],[onclick],[aria-label]') ||
            node.parentElement.childElementCount !== 1 || node.parentElement.matches(roots) ||
            node.parentElement.closest(protectedContent + ',' + modal)) return false;
        const box = node.getBoundingClientRect();
        return ['absolute', 'fixed'].includes(getComputedStyle(node).position) && box.left <= 1 && box.top <= 1 &&
            box.right >= document.documentElement.clientWidth - 1 && box.bottom >= document.documentElement.clientHeight - 1;
    }

    function snapshot(node) {
        if (!node.isConnected || node.matches(roots) || !visible(node)) return;
        let kind;
        if (node.matches(modal)) kind = 'dialog';
        else if (freeMask(node)) kind = 'mask';
        else if (node.matches(floating) && ['absolute', 'fixed'].includes(getComputedStyle(node).position)) kind = 'floating';
        else return;
        const buttons = [...node.querySelectorAll('button,[role=button],a')];
        const guard = guardFor(node, kind, buttons);
        const box = node.getBoundingClientRect();
        const hasMask = kind === 'mask' || !!node.closest(layers) || !!node.previousElementSibling?.matches(layers);
        return { guard, kind, buttons: buttons.length, hasMask,
            width: Math.max(1, Math.round(box.width)), height: Math.max(1, Math.round(box.height)) };
    }

    // 只清理由这条公告独占的全屏遮罩，不点击页面上的业务按钮。
    function clearNotice(dialog) {
        const parent = dialog.parentElement;
        let target = dialog;
        for (let node = parent; node && !node.matches(roots); node = node.parentElement) {
            if (node.tagName !== 'DIV' || node.closest(protectedContent) || node.textContent.trim() !== dialog.textContent.trim()) break;
            const siblings = [...node.children].filter(child => child !== target);
            if (!siblings.every(child => child.matches(layers) && !child.childNodes.length &&
                !child.matches(protectedContent + ',[role],[tabindex],[onclick],[aria-label]'))) break;
            if (!node.matches(layers) && !siblings.length) break;
            target = node;
        }
        target.remove();
    }

    function apply(node, item) {
        if (!item.recorded || item.sample.guard !== 'none' || seen.get(node) !== item || verifying() ||
            node.parentElement !== item.parent || item.href !== location.href) return;
        const current = snapshot(node);
        if (current?.guard !== 'none' || current.kind !== item.sample.kind) return;
        if (current.kind === 'mask') node.remove();
        else clearNotice(node);
    }

    async function record(node, item) {
        try {
            if (!await ipcRenderer.invoke('browser:overlay', item.sample)) return;
            if (item.sample.kind === 'mask') await new Promise(resolve => setTimeout(resolve, 400));
            item.recorded = true;
            apply(node, item);
        } catch {}
    }

    let waiting = false, timer;
    function scan() {
        timer = undefined;
        const challengeVisible = verifying();
        if (waiting !== challengeVisible) {
            waiting = challengeVisible;
            ipcRenderer.send('browser:verification', waiting);
        }
        if (!business) return;
        const current = new Set();
        for (const node of document.querySelectorAll(modal + ',' + layers + ',' + floating)) {
            const sample = snapshot(node);
            if (!sample) continue;
            current.add(node);
            if (seen.has(node)) {
                if (!waiting) apply(node, seen.get(node));
                continue;
            }
            const item = { sample, parent: node.parentElement, href: location.href };
            seen.set(node, item);
            void record(node, item);
        }
        for (const node of seen.keys()) if (!current.has(node)) seen.delete(node);
    }
    const observer = new MutationObserver(() => {
        timer ??= setTimeout(scan, 150);
    });
    observer.observe(document, {
        subtree: true, childList: true, characterData: true,
        attributeFilter: ['class', 'hidden', 'style', 'open', 'src', 'role', 'aria-modal']
    });
    timer = setTimeout(scan, 150);
}
