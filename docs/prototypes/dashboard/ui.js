(() => {
    const paths = {
        panel:'M3 6q0-2 2-2h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2ZM9 4v16',
        copy:'M8 8h13v13H8zM4 16H3V3h13v1',
        up:'m6 15 6-6 6 6',
        live:'M8.5 7.8a5.5 5.5 0 0 0 0 8.4m7-8.4a5.5 5.5 0 0 1 0 8.4M5.5 4.5a10 10 0 0 0 0 15m13-15a10 10 0 0 1 0 15M12 10.2a1.8 1.8 0 1 0 .01 0Z',
        box:'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
        chart:'M3 3v16a2 2 0 0 0 2 2h16M8 15v-4m5 4V4m5 11V8',
        trophy:'M7 3h10v6a5 5 0 0 1-10 0V3ZM7 5H3v2a5 5 0 0 0 5 5m9-7h4v2a5 5 0 0 1-5 5M12 14v4m-4 3h8M9 21l3-3 3 3',
        sync:'M3 10a9 9 0 0 1 15-4l3 3m0-5v5h-5m5 5a9 9 0 0 1-15 4l-3-3m0 5v-5h5',
        script:'M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2Zm2 5 3 3-3 3m6 0h5',
        settings:'M9.5 3.7 10.2 2h3.6l.7 1.7 2.1 1.2 1.9-.2 1.9 3.1-1.2 1.6v2.3l1.2 1.6-1.9 3.2-1.9-.2-2.1 1.2-.7 1.8h-3.6l-.7-1.8-2.1-1.2-1.9.2-1.9-3.2 1.2-1.6V9.4L3.6 7.8l1.9-3.1 1.9.2 2.1-1.2ZM12 7.5a3.2 3.2 0 1 0 .01 0Z',
        moon:'M20.8 14.4A9.1 9.1 0 0 1 9.6 3.2 9.2 9.2 0 1 0 20.8 14.4Z',
        sun:'M12 7a5 5 0 1 0 .01 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.6 1.6M18.4 18.4 20 20M4 20l1.6-1.6M18.4 5.6 20 4',
        refresh:'M20 10a8.5 8.5 0 1 0-.6 6M20 4v6h-6',
        download:'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
        upload:'M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
        clock:'M12 3a9 9 0 1 0 .01 0ZM12 7v5l3 2',
        calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18',
        down:'m6 9 6 6 6-6', right:'m9 6 6 6-6 6', left:'m15 6-6 6 6 6', arrow:'M4 12h16m-7-7 7 7-7 7',
        close:'M6 6l12 12M6 18 18 6', plus:'M5 12h14m-7-7v14', check:'m4 12 5 5L20 6',
        play:'M6 4a1 1 0 0 1 1.5-.8l13 8a1 1 0 0 1 0 1.6l-13 8A1 1 0 0 1 6 20Z',
        pause:'M8 5v14m8-14v14', stop:'M5 5h14v14H5z', history:'M3 4v5h5M3 9a9 9 0 1 1 .6 8M12 7v5l3 2',
        file:'M4 4q0-2 2-2h8l6 6v12q0 2-2 2H6q-2 0-2-2ZM14 2v6h6M8 12h8m-8 4h5',
        alert:'M12 3a9 9 0 1 0 .01 0ZM12 7v6m0 3v.25',
        edit:'M4 16 17 3a2.8 2.8 0 1 1 4 4L8 20l-5 1 1-5Zm11-11 4 4',
        table:'M3 4h18v16H3zM3 10h18M10 10v10',
        layers:'m12 3 10 5-10 5L2 8l10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5',
        store:'M5 3h14l3 6a3.4 3.4 0 0 1-6.7 0 3.3 3.3 0 0 1-6.6 0A3.4 3.4 0 0 1 2 9l3-6ZM4 13v8h16v-8M9 21v-6h6v6',
        users:'M9 3a4 4 0 1 0 .01 0ZM2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M16 3a4 4 0 0 1 0 8m2 3a5 5 0 0 1 4 5v1',
        wallet:'M20 9V7H5a2 2 0 0 1 0-4h12v4M3 5v13q0 2 2 2h15v-4M21 11h-5a2 2 0 0 0 0 4h5z',
        trend:'m3 17 6-6 4 4 8-9m-6 0h6v6',
        bag:'M5 7h14l2 14H3L5 7Zm4 2V5a3 3 0 1 1 6 0v4',
        expand:'m6 5 6 5 6-5M6 14l6 5 6-5', collapse:'m6 10 6-5 6 5m-12 9 6-5 6 5',
        sliders:'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h5m4 0h9M8 4v4m8 2v4m-6 2v4',
        search:'M11 3a8 8 0 1 0 .01 0ZM17 17l5 5', sort:'m8 9 4-4 4 4m-8 6 4 4 4-4',
        flame:'M13 2c1 5-5 6-5 11-1.5-1-2-3-1.6-4.5C1 14 4 22 12 22s11-8 5-14c.3 2-1 3-1 3 .7-4-1-7.5-3-9Z'
    };
    const $ = id => document.getElementById(id);
    const icon = (name, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path ${name === 'settings' ? 'transform="translate(-1 0.4) scale(1.08)"' : ''} d="${paths[name]}"/></svg>`;
    const clean = value => String(value ?? '').replaceAll('\u00b7',' ');
    const esc = value => clean(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
    const number = n => n.toLocaleString('zh-CN',{maximumFractionDigits:2});
    const money = n => '¥' + n.toLocaleString('zh-CN',{minimumFractionDigits:Number.isInteger(n)?0:2,maximumFractionDigits:2});
    const today = new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
    const time = (date = new Date()) => date.toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
    const stores = ['chikoku官方旗舰店','chikoku鞋类旗舰店','chikoku女鞋旗舰店'];
    const products = [
        ['雪球猫爪毛绒棉拖', 582, 59.9], ['厚底羊羔绒雪地靴', 218, 129], ['蝴蝶结玛丽珍单鞋', 176, 129],
        ['复古拼色德训鞋', 126, 149], ['兔耳绒绒包跟棉拖', 245, 59.9], ['复古英伦乐福鞋', 91, 139],
        ['黑色切尔西短靴', 52, 169], ['小黄鸭防滑棉拖', 106, 59.9], ['羊毛厚底一字拖', 73, 69]
    ].map(([name, count, price], i) => ({name,count,price,i,id:String(782625896054 + i * 13972)}));
    const photo = i => `<span aria-hidden="true" class="photo" style="background-position:${i%3*50}% ${Math.floor(i/3)*50}%"></span>`;
    const productMeta = (p, caption) => `${photo(p.i)}<span><b>${p.name}</b><small>${caption}</small></span>`;
    const dialog = $('dialog');
    const notice = $('toast');
    function modal(title, content, footer = '', wide = false) {
        if (notice.parentElement === dialog) document.body.append(notice);
        dialog.classList.toggle('wide',wide);
        dialog.innerHTML = `<div class="between"><h2 id="modalTitle">${esc(title)}</h2>
            <button class="btn icon" aria-label="关闭" id="closeModal">${icon('close')}</button></div>
            <div class="dialog-content">${content}</div>${footer ? `<footer>${footer}</footer>` : ''}`;
        $('closeModal').onclick = closeModal;
        if (!dialog.open) dialog.showModal();
        else $('closeModal').focus({preventScroll:true});
    }
    function closeModal() { dialog.close(); }
    dialog.addEventListener('close', () => {
        if (!dialog.open && notice.parentElement === dialog) document.body.append(notice);
        if (!dialog.open) dialog.replaceChildren();
    });
    dialog.onclick = e => {
        if (e.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        if (e.x < rect.left || e.x > rect.right || e.y < rect.top || e.y > rect.bottom) closeModal();
    };
    let toastTimer;
    function toast(text) {
        const node = notice;
        node.textContent = clean(text);
        node.classList.add('visible');
        if (dialog.open) dialog.append(node);
        else document.body.append(node);
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => node.classList.remove('visible'),2600);
    }
    function download(filename, content) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(content instanceof Blob ? content : new Blob([content],{type:'text/plain;charset=utf-8'}));
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href),3000);
    }
    function csv(filename, rows) {
        download(filename, '\uFEFF' + rows.map(row => row.map(value => {
            const text = clean(value);
            return '"' + (/^\s*[=+@-]/.test(text) && !Number.isFinite(Number(value)) ? "'" : '') + text.replaceAll('"','""') + '"';
        }).join(',')).join('\r\n'));
    }
    const pages = {
        live:['直播监控','live'], products:['乘方商品','box'], performance:['业绩汇总','chart'],
        industry:['行业榜单','trophy'], sync:['同步','sync']
    };
    const current = () => Object.hasOwn(pages,location.hash.slice(1)) ? location.hash.slice(1) : 'live';
    const settings = {theme:'light',interval:30,feishu:'直播运营数据'};
    window.ui = { $, icon, clean, esc, number, money, today, time, stores, products, photo, productMeta, modal, closeModal, toast, download, csv, current, settings };
    function theme(mode) {
        settings.theme = mode;
        const dark = mode === 'dark';
        document.documentElement.classList.toggle('dark',dark);
        $('theme').innerHTML = icon(dark ? 'sun' : 'moon',19);
        $('theme').ariaLabel = $('theme').title = dark ? '浅色模式' : '深色模式';
    }
    function showSettings() {
        modal('系统设置', `<div class="stack">
            <div class="row between"><h3>外观</h3><div class="seg" id="themeOptions">
                <button data-mode="light">${icon('sun',15)}浅色</button><button data-mode="dark">${icon('moon',15)}深色</button>
            </div></div>
            <div class="row between"><h3>自动刷新</h3><select id="interval" aria-label="自动刷新间隔">
                ${[0,15,30,60].map(n => `<option value="${n}" ${n === settings.interval ? 'selected' : ''}>${n ? n+' 秒' : '关闭'}</option>`).join('')}
            </select></div>
            <div class="row between"><h3>Chrome 连接</h3><div class="row"><span class="muted" id="checkResult">模拟连接</span><button class="btn small" id="testLink">测试连接</button></div></div>
            <div class="row between"><h3>飞书多维表格</h3><span class="muted">${settings.feishu}</span></div>
            <span class="small muted">交互原型使用示例数据，采集和同步仅在本页模拟。</span>
        </div>`, '<button class="btn primary" id="saveSettings">完成</button>');
        function updateChoice() {
            for (const b of $('themeOptions').children) b.classList.toggle('active',b.dataset.mode === settings.theme);
        }
        updateChoice();
        $('themeOptions').onclick = event => {
            const button = event.target.closest('[data-mode]');
            if (button) { theme(button.dataset.mode); updateChoice(); }
        };
        $('interval').onchange = () => { settings.interval = Number($('interval').value); window.liveRefreshTimer(); };
        $('testLink').onclick = () => {
            $('checkResult').textContent = '模拟连接正常';
            $('checkResult').className = 'green';
        };
        $('saveSettings').onclick = closeModal;
    }
    const records = [];
    function commands() {
        modal('脚本控制', `<div class="stack"><div class="fields">
            <label>罗盘大屏<select id="target">${stores.map((s,i) => `<option value="${i}">${s}</option>`).join('')}</select></label>
            <label>指令<select id="cmd"><option>刷新数据</option><option>暂停采集</option><option>继续采集</option></select></label></div>
            <h3>指令记录</h3><div id="logs" class="stack"></div></div>`, '<button class="btn primary" id="execute">模拟发送</button>');
        function update() {
            $('logs').innerHTML = records.slice(0,6).map(log => `<div class="between"><span class="muted small">${log}</span> <span class="green small">已执行</span></div>`).join('') || '<span class="small muted">暂无指令</span>';
        }
        update();
        $('execute').onclick = () => {
            const target = +$('target').value;
            window.liveCommand(target,$('cmd').selectedIndex);
            records.unshift(`${time()}  ${stores[target]}  ${$('cmd').value}`);
            update();
        };
    }
    function render() {
        closeModal();
        const id = current();
        for (const link of $('nav').children) {
            if (link.hash === '#' + id) link.setAttribute('aria-current','page');
            else link.removeAttribute('aria-current');
        }
        $('workspaceTools').replaceChildren();
        document.body.dataset.view = id;
        document.title = `${pages[id][0]} | w-小助手 交互原型`;
        $('page').replaceChildren();
        window[id+'Page']();
        window.scrollTo(0,0);
        if (!matchMedia('(prefers-reduced-motion:reduce)').matches)
            $('page').animate([{transform:'translateY(2px)',opacity:.5},{transform:'none',opacity:1}],{duration:150,easing:'ease-out'});
    }
    window.addEventListener('DOMContentLoaded', () => {
        $('nav').innerHTML = Object.entries(pages).map(([key,[name,i]]) => `<a href="#${key}" title="${name}" aria-label="${name}">${icon(i,18)}<span>${name}</span></a>`).join('');
        $('fold').innerHTML = icon('panel');
        $('fold').onclick = () => {
            const small = document.body.classList.toggle('compact');
            $('fold').title = $('fold').ariaLabel = small ? '展开侧栏' : '收起侧栏';
            $('fold').setAttribute('aria-expanded',!small);
        };
        document.querySelector('.tools').innerHTML = `<button id="commands" title="脚本控制" aria-label="脚本控制">${icon('script',17)}<span>脚本控制</span></button>
            <button id="settings" title="系统设置" aria-label="系统设置">${icon('settings',18)}<span>系统设置</span></button>
            <button id="theme"></button>`;
        theme('light');
        $('theme').onclick = () => theme(settings.theme === 'dark' ? 'light' : 'dark');
        $('commands').onclick = commands;
        $('settings').onclick = showSettings;
        window.addEventListener('keydown', e => {
            if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); showSettings(); }
        });
        window.addEventListener('hashchange', render);
        window.liveRefreshTimer();
        render();
    });
})();
