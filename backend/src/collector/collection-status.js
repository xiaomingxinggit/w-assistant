function createCollectionStatus() {
    const pages = new Map();
    let current, disposed = false;

    function attach(page) {
        if (disposed || !page?.evaluate || page.isClosed?.() || pages.has(page)) return;
        let pending = false, rendering = false;
        async function refresh() {
            if (!current || !pages.has(page)) return;
            if (rendering) {
                pending = true;
                return;
            }
            rendering = true;
            do {
                pending = false;
                try {
                    await page.evaluate(renderCollectionStatus, current);
                } catch {
                    // 导航会销毁旧文档，下一次页面加载会重绘最新状态。
                }
            } while (pending && pages.has(page));
            rendering = false;
        }
        function detach() {
            pages.delete(page);
            page.off('domcontentloaded', refresh);
            page.off('close', detach);
        }
        pages.set(page, { refresh, detach });
        page.on('domcontentloaded', refresh);
        page.on('close', detach);
        void refresh();
    }

    return {
        attach,
        update(status) {
            if (disposed) return;
            current = status;
            for (const { refresh } of pages.values()) void refresh();
        },
        dispose() {
            disposed = true;
            for (const [page, { detach }] of pages) {
                detach();
                void page.evaluate(renderCollectionStatus, null).catch(() => {});
            }
        }
    };
}

// Playwright 会序列化整个函数，油猴脚本独立安装时也需要这段渲染逻辑。
function renderCollectionStatus(status, owner = 'browser') {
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
    root.querySelector('span').textContent = state === 'waiting' ? '待验证' : state === 'paused' ? '已暂停' : '采集中';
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

module.exports = { createCollectionStatus, renderCollectionStatus };
