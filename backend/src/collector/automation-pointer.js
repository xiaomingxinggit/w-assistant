// Adapted from MyTest scripts/compass/pointer.mjs. See industry/NOTICE.txt.
// Playwright 会将整个函数序列化到任务页，不能引用模块作用域。
function installPointer() {
    if (window !== top) return;
    if (location.origin === 'https://compass.jinritemai.com') {
        if (!['/shop', '/shop/chance/merchandise-shop-rank', '/shop/chance/merchandise-product-rank']
            .includes(location.pathname)) return;
    } else if (!['https://fxg.jinritemai.com', 'https://qianchuan.jinritemai.com'].includes(location.origin)) return;

    const key = Symbol.for('w-assistant.pointer');
    function mount() {
        if (window[key]) return;
        const frame = document.createElement('div');
        frame.dataset.compassGlow = '';
        frame.setAttribute('aria-hidden', 'true');
        frame.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;' +
            'border-radius:7px;outline:2px solid transparent;outline-offset:-2px;' +
            'box-shadow:inset 0 0 0 2px #147aff,inset 0 0 0 3px rgba(110,211,255,.78),' +
            'inset 0 0 10px 3px rgba(0,141,255,.44),inset 0 0 32px 5px rgba(0,103,255,.17)';

        // 只让柔光层改变透明度，避免细边和指针一起变暗。
        const glow = document.createElement('div');
        glow.style.cssText = 'position:absolute;inset:0;border-radius:inherit;pointer-events:none;opacity:.55;' +
            'box-shadow:inset 0 0 17px 4px rgba(0,161,255,.55),inset 0 0 44px 7px rgba(0,101,255,.45)';
        const host = document.createElement('div');
        host.dataset.compassPointer = '';
        host.style.cssText = 'all:initial;position:fixed;top:0;left:0;pointer-events:none;' +
            'width:21px;height:21px;transform:translate3d(calc(50vw - 3px),calc(50vh - 3px),0)';
        const root = host.attachShadow({ mode: 'open' });
        const halo = document.createElement('div');
        halo.style.cssText = 'position:absolute;left:-54px;top:-52px;width:122px;height:122px;' +
            'background:radial-gradient(circle closest-side,rgba(139,62,239,.41),rgba(139,62,239,.31) 23%,' +
            'rgba(139,62,239,.13) 50%,rgba(139,62,239,.035) 73%,transparent 100%)';
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 26 26');
        svg.style.cssText = 'position:relative;width:100%;height:100%;transform-origin:3px 3px';
        const arrow = document.createElementNS(svg.namespaceURI, 'path');
        arrow.setAttribute('d', 'M2.3 5.4Q1.3 1 5.7 2.3L21.6 7.8C24.6 8.8 24.6 12 21.7 13.1L16.7 15.1Q15.6 15.5 15.2 16.7L13.1 22C12 25.1 8.6 24.9 7.7 21.8Z');
        arrow.setAttribute('fill', '#080808');
        arrow.setAttribute('stroke', '#f5f5f5');
        arrow.setAttribute('stroke-width', '2.2');
        svg.append(arrow);
        root.append(halo, svg);
        frame.append(glow, host);
        document.documentElement.append(frame);

        const reduced = matchMedia('(prefers-reduced-motion: reduce)');
        let breathing;
        function updateGlow() {
            breathing?.cancel();
            if (reduced.matches) {
                for (const animation of host.getAnimations()) animation.finish();
                return;
            }
            breathing = glow.animate([{ opacity: .08 }, { opacity: 1 }], {
                duration: 2200, easing: 'ease-in-out', direction: 'alternate', iterations: Infinity
            });
        }

        function press() {
            if (reduced.matches) return;
            svg.animate([{ transform: 'scale(1)' }, { transform: 'scale(.84)' }, { transform: 'scale(1)' }], 210);
        }

        function position(node) {
            // Playwright 点击可见部分的中心。箭头尖端偏移 3px，缩窗后也要留在视口内。
            const rect = node.getBoundingClientRect();
            const x = (Math.max(rect.left, 0) + Math.min(rect.right, innerWidth)) / 2;
            const y = (Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2;
            const left = 'min(' + (x - 3) + 'px,100vw - ' + Math.min(21, innerWidth - x + 3) + 'px)';
            const top = 'min(' + (y - 3) + 'px,100vh - ' + Math.min(21, innerHeight - y + 3) + 'px)';
            return { x, y, transform: 'translate3d(' + left + ',' + top + ',0)' };
        }

        async function move(node) {
            const from = host.getBoundingClientRect();
            const to = position(node);
            const distance = Math.hypot(to.x - from.left - 3, to.y - from.top - 3);
            if (distance < 1 || reduced.matches || document.hidden) {
                host.style.transform = to.transform;
                return;
            }
            const duration = Math.min(780, 300 + distance * .4);
            const movement = host.animate([{ transform: host.style.transform }, { transform: to.transform }], {
                duration, easing: 'cubic-bezier(.35,0,.2,1)', fill: 'both'
            });
            // 页面可能暂停或取消全部动画，操作不能一直等待 finished。
            const deadline = setTimeout(() => movement.cancel(), duration + 250);
            try {
                await movement.finished.catch(() => {});
                host.style.transform = node.isConnected ? position(node).transform : to.transform;
            } finally {
                clearTimeout(deadline);
                movement.cancel();
            }
        }

        window[key] = { move, press };
        updateGlow();
        reduced.addEventListener('change', updateGlow);
        document.addEventListener('pointerdown', event => {
            if (event.isTrusted) press();
        }, true);
    }

    if (document.documentElement) return mount();
    const observer = new MutationObserver(() => {
        if (!document.documentElement) return;
        observer.disconnect();
        mount();
    });
    observer.observe(document, { childList: true });
}

async function pointAt(page, control, timeout = 10000) {
    await page.bringToFront();
    await control.scrollIntoViewIfNeeded({ timeout });
    await control.evaluate(node => window[Symbol.for('w-assistant.pointer')]?.move(node), undefined, { timeout });
}

module.exports = { installPointer, pointAt };
