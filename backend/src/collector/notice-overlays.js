// Playwright 在任务标签页内单独执行此函数，不共享 Node.js 作用域。
function watchNoticeOverlays() {
    if (window !== top || ![
        'https://fxg.jinritemai.com', 'https://qianchuan.jinritemai.com', 'https://compass.jinritemai.com'
    ].includes(location.origin)) return;
    const installed = Symbol.for('w-assistant.notice-overlays');
    if (window[installed]) return;

    const modal = '[role="dialog"][aria-modal="true"]';
    const protectedContent = '#captcha_container, iframe, form, input:not([type="hidden"]), textarea, select, ' +
        '[contenteditable="true"], [role="slider"], [role="combobox"], [role="alertdialog"], [aria-busy="true"]';
    const close = 'button[aria-label*="关闭"]';

    function isNotice(dialog) {
        if (!dialog.checkVisibility() || !dialog.querySelector(close) || dialog.closest(protectedContent) ||
            dialog.querySelector(protectedContent + ', ' + modal)) return false;
        const text = dialog.innerText;
        if (/验证码|滑块|安全验证|登录|授权|二次确认|是否确认/.test(text)) return false;
        const heading = dialog.querySelector('h1,h2,h3,h4,[role="heading"],[class*="modal-title"]');
        const title = (heading?.innerText || text).trim().replace(/^×\s*/, '').split('\n')[0].replace(/\s/g, '');
        const actions = [...dialog.querySelectorAll('button, a, [role="button"]')]
            .filter(button => !button.matches(close)).map(button => button.innerText.trim());
        if (!actions.length) return false;
        if (dialog.matches('.aurora-qc-modal') && title === '低效计划清理通知') {
            return actions.length === 1 && actions[0] === '去删除';
        }
        const correction = dialog.matches('.ws-arrival-modal') && /^商品信息不一致请在\d+天内修改$/.test(title);
        return (correction || /(通知|公告)$/.test(title)) &&
            actions.every(label => /^(我?知道了|查看详情|稍后再说|关闭)$/.test(label));
    }

    function isMask(node, dialog) {
        if (!node || node.childElementCount || node.textContent.trim() || node.matches(protectedContent) ||
            /captcha|verify|loading|spinner/i.test(node.id + ' ' + node.className) || !coversPage(node)) return false;
        if ([...dialog.classList].some(name => name.endsWith('-modal') && node.classList.contains(name + '-mask'))) return true;
        const parent = node.parentElement;
        if (parent.tagName !== 'DIV' || parent.childElementCount !== 2 || parent.matches('#root, #app, [role="main"]')) return false;
        const style = getComputedStyle(node);
        return style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.backdropFilter !== 'none';
    }

    function coversPage(node) {
        if (node.tagName !== 'DIV' || !['absolute', 'fixed'].includes(getComputedStyle(node).position)) return false;
        const box = node.getBoundingClientRect();
        return box.left <= 1 && box.top <= 1 && box.right >= document.documentElement.clientWidth - 1 &&
            box.bottom >= document.documentElement.clientHeight - 1;
    }

    function removeNotice(dialog) {
        let target = dialog;
        // 遮罩可能包住面板，也可能与面板的定位层并列。只沿通知独占的容器向上查找。
        for (let node = dialog; node && node !== document.body; node = node.parentElement) {
            const parent = node.parentElement;
            if (!parent || parent.matches(protectedContent + ', ' + modal)) break;
            const mask = [node.previousElementSibling, node.nextElementSibling].find(sibling => isMask(sibling, dialog));
            mask?.remove();
            if (parent.childElementCount !== 1 || parent.tagName !== 'DIV' || parent.matches('#root, #app, [role="main"]')) break;
            if (coversPage(parent)) target = parent;
        }
        target.remove();
    }

    function scan() {
        pending = false;
        const dialogs = document.querySelectorAll(modal);
        hasDialog = dialogs.length > 0;
        for (const dialog of dialogs) {
            if (isNotice(dialog)) removeNotice(dialog);
        }
    }

    let pending = false;
    let hasDialog = false;
    const observer = new MutationObserver(records => {
        if (pending) return;
        if (!hasDialog && !records.some(change => change.addedNodes.length ||
            change.attributeName === 'role' || change.attributeName === 'aria-modal')) return;
        pending = true;
        setTimeout(scan, 20);
    });
    window[installed] = true;
    observer.observe(document, {
        subtree: true, childList: true, characterData: true,
        attributeFilter: ['role', 'aria-modal', 'aria-label', 'class', 'hidden', 'style']
    });
    scan();
}

module.exports = { watchNoticeOverlays };
