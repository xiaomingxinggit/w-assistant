// 采集脚本的 move 是元素定位，实际点击由隔离世界监听，避免同时绘制 Web 版指针。
function useTaskPointer() {
    if (window !== top || !/^https:\/\/(fxg|qianchuan|compass)\.jinritemai\.com$/.test(location.origin)) return;
    window[Symbol.for('w-assistant.pointer')] = {
        move(node) { node.dispatchEvent(new Event('w-assistant:point', { bubbles: true })); },
        press() {}
    };
}

function installPointer() {
    if (window.taskPointer || !/^https:\/\/(fxg|qianchuan|compass)\.jinritemai\.com$/.test(location.origin)) return;
    const host = document.createElement('div');
    host.dataset.taskPointer = '';
    host.setAttribute('aria-hidden', 'true');
    host.inert = true;
    host.style.cssText = 'all:initial!important;position:fixed!important;width:0!important;height:0!important;' +
        'z-index:2147483647!important;pointer-events:none!important;overflow:visible!important';
    const shadow = host.attachShadow({ mode: 'open' });
    const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    arrow.setAttribute('viewBox', '0 0 22 27');
    arrow.style.cssText = 'position:absolute;left:-2px;top:-2px;width:22px;height:27px;pointer-events:none;' +
        'filter:drop-shadow(0 1px 2px #07195266)';
    const shape = document.createElementNS(arrow.namespaceURI, 'path');
    shape.setAttribute('d', 'M2 2L20 15L12 16L16 24L12 26L8 18L2 23Z');
    shape.setAttribute('fill', '#163bda');
    shape.setAttribute('stroke', 'white');
    shape.setAttribute('stroke-width', '1.7');
    shape.setAttribute('stroke-linejoin', 'round');
    arrow.append(shape);
    shadow.append(arrow);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const protectedContent = 'input[type=password],input[autocomplete=one-time-code],#captcha_container,' +
        '[class*="captcha" i],[class*="verify" i],[class*="login" i],[class*="qrcode" i],iframe[src*="captcha" i]';
    let timer, lastX = 0, lastY = 0;

    function show(x, y, press) {
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight ||
            /login|passport|sign-?in|oauth|authorize|captcha|verify|verification/i.test(location.pathname + location.hash) ||
            document.elementFromPoint(x, y)?.closest(protectedContent)) {
            host.remove();
            return;
        }
        // 波纹固定在实际按下位置，仅箭头跟随下一次定位。
        if (host.isConnected && !reduce.matches && (x !== lastX || y !== lastY)) {
            arrow.animate([{ transform: 'translate(' + (lastX - x) + 'px,' + (lastY - y) + 'px)' }, { transform: 'none' }],
                { duration: 95, easing: 'ease-out' });
        }
        lastX = x;
        lastY = y;
        host.style.setProperty('left', x + 'px', 'important');
        host.style.setProperty('top', y + 'px', 'important');
        if (!host.isConnected) document.documentElement.append(host);
        if (press) {
            const ring = document.createElement('span');
            ring.dataset.ripple = '';
            ring.style.cssText = 'position:fixed;width:28px;height:28px;pointer-events:none;border-radius:50%;' +
                'border:2px solid #2352ef;background:#2352ef30;box-shadow:0 0 0 1px white';
            ring.style.left = x - 16 + 'px';
            ring.style.top = y - 16 + 'px';
            shadow.prepend(ring);
            const frames = reduce.matches ? [{ opacity: 1 }, { opacity: 0 }] :
                [{ transform: 'scale(.22)', opacity: 1 }, { transform: 'scale(1.55)', opacity: 0 }];
            ring.animate(frames, { duration: reduce.matches ? 180 : 440, easing: 'ease-out' }).onfinish = () => ring.remove();
        }
        clearTimeout(timer);
        timer = setTimeout(() => host.remove(), 1450);
    }

    function point(event) {
        if (event.isTrusted || !(event.target instanceof Element) || event.target.closest(protectedContent)) return;
        const rect = event.target.getBoundingClientRect();
        if (rect.width && rect.height) show(rect.x + rect.width / 2, rect.y + rect.height / 2, event.type === 'click');
    }
    function close() {
        clearTimeout(timer);
        host.remove();
        window.removeEventListener('click', point, true);
        window.removeEventListener('w-assistant:point', point, true);
        delete window.taskPointer;
    }
    window.addEventListener('click', point, { capture: true, passive: true });
    window.addEventListener('w-assistant:point', point, { capture: true, passive: true });
    window.taskPointer = { show, close };
}

const install = '(' + installPointer.toString() + ')()';

function attachTaskPointer(contents) {
    let paused = false;
    function run(code) {
        if (contents.isDestroyed()) return;
        // 导航可能随时销毁页面，指示器不能阻塞采集或用户交互。
        void contents.executeJavaScriptInIsolatedWorld(1002, [{ code }]).catch(() => {});
    }
    const ready = () => { if (!paused) run(install); };
    contents.on('dom-ready', ready);
    if (!contents.isLoadingMainFrame()) ready();
    return {
        show({ type, x, y }) {
            if (paused || (type !== 'mousePressed' && type !== 'mouseMoved') || !Number.isFinite(x) || !Number.isFinite(y)) return;
            run('window.taskPointer?.show(' + x + ',' + y + ',' + (type === 'mousePressed') + ')');
        },
        pause(value) {
            paused = value;
            if (value) run('window.taskPointer?.close()');
            else ready();
        },
        close() {
            contents.off('dom-ready', ready);
            run('window.taskPointer?.close()');
        }
    };
}

module.exports = { attachTaskPointer, useTaskPointer };
