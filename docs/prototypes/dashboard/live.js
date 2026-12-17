(() => {
    const { $, icon, number, money, stores, products, time, productMeta, modal, toast, csv, settings } = ui;
    const colors = ['var(--live-one)','var(--live-two)','var(--live-three)'];
    const roomNames = ['官方旗舰店','鞋类旗舰店','女鞋旗舰店'];
    const rooms = stores.map((name,i) => ({
        i, name, viewers:[22459,15480,11560][i], buyers:[814,521,352][i],
        cost:[10580,7264,4680][i], watch:[95,82,76][i], old:[28.65,23.18,21.05][i],
        interact:[11.75,10.92,8.97][i], follow:[4.25,3.88,2.91][i], refund:[3.25,4.31,2.65][i],
        updated:new Date(), duration:[10180,9274,7420][i], paused:false,
        items:products.map(p => {
            const first = Math.round(p.count * (.43 + p.i%3 * .04));
            const second = Math.round(p.count * (.34 - p.i%2 * .06));
            const count = [first, second, p.count-first-second][i];
            return {...p,count,shows:count*(90+p.i*7+i*3)+p.i*103,clicks:count*(10+(p.i*7)%11+i)};
        })
    }));
    const total = (items, key) => items.reduce((s,item) => s + key(item),0);
    const amount = p => p.price * p.count;
    const sales = room => total(room.items,amount);
    const ratio = (n,d) => (n/d*100).toFixed(2)+'%';
    const gpm = room => sales(room)*1000/room.viewers;
    const duration = n => [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(v => String(v).padStart(2,'0')).join(':');
    const expanded = new Set();
    const sorts = rooms.map(() => ({index:0,desc:true}));
    const state = {metric:0, minutes:60, selected:new Set([0,1,2]), secondary:false, tick:0};

    const metrics = [
        ['支付金额',() => money(total(rooms,sales))],
        ['观看人数',() => number(total(rooms,r => r.viewers))],
        ['观看成交率',() => ratio(total(rooms,r => r.buyers),total(rooms,r => r.viewers))],
        ['投放消耗',() => money(total(rooms,r => r.cost))]
    ];
    const profiles = [
        [22,42,39,31,47,62,47,75,52,48,38,68,73,49,61,54,44,59,36,48,71,68,55,52,80,57,76,55,53,77,68],
        [15,32,35,41,39,29,55,48,62,44,36,38,43,31,46,52,39,43,32,27,57,32,48,33,30,45,58,42,39,50,56],
        [12,23,34,23,25,32,39,26,21,44,35,29,24,31,29,23,32,56,35,41,35,28,22,31,37,45,33,43,39,21,35]
    ];
    // 各时间窗口共用同一组分钟样本，切换区间时保持重叠时刻的值一致。
    function minuteSeries(room) {
        let seed = 7381 + room.i;
        const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
        const profile = profiles[room.i];
        const sampleCount = Math.min(181,Math.floor(room.duration/60)+1);
        const weights = Array.from({length:sampleCount},(_,offset) => {
            const j = offset+181-sampleCount;
            const target = profile[Math.floor(j/6)];
            const traffic = target*(.79+random()*.39);
            const buyers = traffic*(.65+random()*.7);
            return [buyers*(.9+random()*.2),traffic,buyers,traffic*(.77+random()*.46)];
        });
        const totals = [sales(room),room.viewers,room.buyers,room.cost];
        const scale = totals.map((n,k) => n/total(weights,row=>row[k]));
        return [...Array(181-sampleCount).fill(null), ...weights.map(row => row.map((n,k) => n*scale[k]))];
    }
    const history = rooms.map(minuteSeries);
    function drawChart() {
        const {metric,minutes,selected} = state;
        const values = history.map(samples => samples.slice(-minutes-1).map(row => !row ? null : metric===2 ? row[2]/row[1]*100 : row[metric]));
        const maxValue = Math.max(...values.flat());
        const step = [1,2,5,10,20,25,40,50,75,100,150,200,250,300,400,500].find(n=>4*n>=maxValue) || Math.ceil(maxValue/4);
        const max = step*4;
        const format = n => n===null ? '—' : metric===2 ? +n.toFixed(2)+'%' : number(Math.round(n));
        const ref = Math.max(...rooms.map(r => r.updated.getTime()));
        const label = index => time(new Date(ref-(minutes-index)*60000)).slice(0,5);
        const chart = $('chart');
        chart.innerHTML = `
            <div class="y-labels">${[4,3,2,1,0].map(n => `<span>${format(step*n)}</span>`).join('')}</div>
            <div class="plot" tabindex="0" role="slider" aria-label="${metrics[metric][0]}趋势，方向键查看数据" aria-valuemin="0" aria-valuemax="${minutes}" aria-valuenow="${minutes}">
                <svg class="lines" viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
                    ${[0,50,100,150,200].map(y => `<path d="M0 ${y} H1000" stroke="var(--line)" vector-effect="non-scaling-stroke"/>`).join('')}
                    ${values.map((line,i) => {
                        if (!selected.has(i)) return '';
                        const path = line.map((v,j) => v===null ? '' : `${line[j-1]==null?'M':'L'}${j*1000/minutes} ${200-v/max*200}`).join('');
                        return `<path d="${path}" stroke="${colors[i]}" stroke-linejoin="round" stroke-linecap="round" fill="none" stroke-width="1.65" vector-effect="non-scaling-stroke"/>`;
                    }).join('')}
                </svg>
                <div class="x-labels">${Array.from({length:7},(_,i) => `<span>${label(minutes*i/6)}</span>`).join('')}</div>
                <div class="cursor" hidden></div><div class="tip" hidden></div>
            </div>`;
        const plot = chart.querySelector('.plot');
        const tip = plot.querySelector('.tip');
        const cursor = plot.querySelector('.cursor');
        let index = minutes;
        function show(position) {
            index = Math.min(minutes,Math.max(0,position));
            const x = index/minutes;
            cursor.hidden = tip.hidden = false;
            cursor.style.left = (x*100)+'%';
            cursor.innerHTML = values.map((line,i) => selected.has(i) && line[index]!=null ? `<i class="end-point" style="color:${colors[i]};bottom:${line[index]/max*100}%"></i>` : '').join('');
            tip.innerHTML = `<b>${label(index)}　${metrics[metric][0]}${[0,3].includes(metric) ? '（元）':''}</b>` +
                values.map((line,i) => selected.has(i) ? `<div class="between"><span><i style="background:${colors[i]}"></i>${roomNames[i]}</span>${format(line[index])}</div>` : '').join('');
            tip.style.left = Math.min(plot.clientWidth-tip.offsetWidth+6,Math.max(-22,x*plot.clientWidth+(x>.57 ? -tip.offsetWidth-12 : 12)))+'px';
            plot.setAttribute('aria-valuenow',index);
            plot.setAttribute('aria-valuetext',tip.innerText);
        }
        const hide = () => { cursor.hidden = tip.hidden = true; };
        plot.onpointermove = plot.onpointerdown = e => show(Math.round(minutes*(e.clientX-plot.getBoundingClientRect().left)/plot.clientWidth));
        plot.onpointerleave = plot.onblur = hide;
        plot.onfocus = () => show(index);
        plot.onkeydown = e => {
            if (e.key === 'Escape') hide();
            if (['ArrowLeft','ArrowRight'].includes(e.key)) { e.preventDefault(); show(index+(e.key==='ArrowLeft' ? -1 : 1)); }
        };
    }
    function drawOverview() {
        $('metrics').innerHTML = metrics.map(([name,read],i) => `<button data-metric="${i}" aria-pressed="${state.metric===i}">
            <span>${name}</span><strong>${read()}</strong></button>`).join('');
        $('legend').innerHTML = roomNames.map((n,i) => `<button data-series="${i}" aria-pressed="${state.selected.has(i)}"><i style="background:${colors[i]}"></i>${n}</button>`).join('');
        $('periods').innerHTML = [30,60,180].map(n => `<button data-period="${n}" aria-pressed="${state.minutes===n}" class="${state.minutes===n?'active':''}">近${n===30?'30分钟':n/60+'小时'}</button>`).join('');
        drawChart();
    }
    function ranked() {
        return products.map(p => ({...p,count:total(rooms,r => r.items[p.i].count)})).sort((a,b) => amount(b)-amount(a));
    }
    function rankingRows(all = false) {
        return ranked().slice(0,all ? products.length : 5).map((p,i) => `<button data-detail="${p.i}" class="rank">
            <span class="rank-id">${i+1}</span><span class="product-meta">${productMeta(p,`成交 ${number(p.count)} 单`)}</span>
            <strong>${money(amount(p))}</strong></button>`).join('');
    }
    function productDetail(index, back) {
        const p = ranked().find(v => v.i === index);
        modal('商品详情',`<div class="stack">
            <div class="row item-head"><div class="product-meta">${productMeta(p,`商品 ID  ${p.id}`)}</div><strong>${money(amount(p))}</strong></div>
            <div class="table-scroll"><table><thead><tr><th>直播间</th><th class="num">曝光人数</th><th class="num">成交单数</th><th class="num">支付金额</th></tr></thead>
            <tbody>${rooms.map(r => `<tr><td>${r.name}</td><td class="num">${number(r.items[index].shows)}</td><td class="num">${r.items[index].count}</td><td class="num">${money(amount(r.items[index]))}</td></tr>`).join('')}</tbody></table></div></div>`,
            `${back?'<button class="btn" id="backList">返回热榜</button>':''}<button class="btn primary" id="findItem">查看乘方商品${icon('arrow',15)}</button>`);
        if (back) $('backList').onclick = allProducts;
        $('findItem').onclick = () => window.findProduct(p.id);
    }
    function allProducts() {
        modal('商品热榜',`<div id="fullList">${rankingRows(true)}</div>`);
        $('fullList').onclick = e => {
            const row = e.target.closest('[data-detail]');
            if (row) productDetail(+row.dataset.detail,true);
        };
    }
    const columns = [
        ['支付金额',sales,money],['千次成交额',gpm,money],['观看成交率',r=>r.buyers/r.viewers,n=>ratio(n,1)],
        ['人均观看',r=>r.watch,n=>`${Math.floor(n/60)}分${n%60}秒`],['投放消耗',r=>r.cost,money],
        ['成交老粉占比',r=>r.old,n=>n+'%'],['观看互动率',r=>r.interact,n=>n+'%'],['观看关注率',r=>r.follow,n=>n+'%'],['退款金额占比',r=>r.refund,n=>n+'%']
    ];
    const subColumns = [
        ['支付金额',amount,money],['曝光人数',p=>p.shows,number],['点击人数',p=>p.clicks,number],
        ['曝光点击率',p=>p.clicks/p.shows,n=>ratio(n,1)],['点击成交率',p=>p.count/p.clicks,n=>ratio(n,1)],
        ['商品千次成交',p=>amount(p)*1000/p.shows,money]
    ];
    function itemTable(r) {
        const sort = sorts[r.i];
        const by = subColumns[sort.index][1];
        const items = [...r.items].sort((a,b) => (by(a)-by(b))*(sort.desc?-1:1));
        return `<div class="subtable"><table><thead><tr><th>商品</th>
            ${subColumns.map(([title],i) => `<th class="num"><button class="${sort.index===i?'blue':''}" data-sort="${r.i},${i}">${title} ${sort.index===i ? sort.desc?'↓':'↑':icon('sort',13)}</button></th>`).join('')}</tr></thead>
            <tbody>${items.map(p => `<tr><td><button data-detail="${p.i}" class="product-meta">${productMeta(p,`# ${p.i+1}　${money(p.price)}`)}</button></td>
            ${subColumns.map(([,fn,fmt]) => `<td class="num">${fmt(fn(p))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    }
    function roomTable() {
        const keys = state.secondary ? [1,2,6,7,8,5] : [0,1,2,3,4,5];
        const open = expanded.size === rooms.length;
        $('toggleAll').innerHTML = icon(open?'collapse':'expand',15)+(open?'全部收起':'全部展开');
        $('roomView').innerHTML = ['核心指标','互动与退款'].map((s,i) => `<button data-secondary="${i}" aria-pressed="${+state.secondary===i}" class="${+state.secondary===i?'active':''}">${s}</button>`).join('');
        $('roomTable').innerHTML = `<thead><tr><th>直播间</th>${keys.map(k=>`<th class="num">${columns[k][0]}</th>`).join('')}<th class="num">更新时间</th><th aria-label="商品明细"></th></tr></thead><tbody>
            ${rooms.map(r => {
                const active = expanded.has(r.i);
                const id = r.i;
                return `<tr class="room" data-room="${id}">
                    <td><button class="meta" aria-expanded="${active}">
                        <i class="store-key" style="background:${colors[id]}"></i>
                        <span><b>${r.name}</b><span class="live-time">${r.paused ? '<span class="amber">已暂停</span>' : ''}${duration(r.duration)}</span></span>
                    </button></td>
                    ${keys.map(k => {
                        const [,fn,fmt] = columns[k];
                        return `<td class="num" data-label="${columns[k][0]}">${fmt(fn(r))}</td>`;
                    }).join('')}<td class="num muted">${time(r.updated)}</td><td><span class="room-arrow">${icon('right',15)}</span></td>
                </tr>${active ? `<tr class="extra"><td colspan="9">${itemTable(r)}</td></tr>` : ''}`;
            }).join('')}</tbody>`;
    }
    function renderData() {
        if (!$('roomTable')) return;
        const online = rooms.filter(r=>!r.paused).length;
        $('online').className = online ? 'muted' : 'amber';
        $('online').innerHTML = `<i></i>${online ? online+' 个直播间在线':'采集已暂停'}`;
        $('updated').textContent = '更新于 '+time(new Date(Math.max(...rooms.map(r=>r.updated.getTime()))));
        drawOverview();
        $('hotList').innerHTML = rankingRows();
        roomTable();
    }
    function refresh(id, manual = false) {
        const changed = rooms.filter(r => (id==null || r.i === id) && (!r.paused || id!=null));
        if (changed.length) state.tick++;
        for (const r of changed) {
            const p = r.items[(state.tick + 2*r.i)%products.length];
            p.count++;
            p.shows+=75;
            p.clicks+=10;
            r.viewers+=23+r.i;
            r.cost+=12+r.i;
            r.buyers++;
            const now = new Date();
            const elapsed = Math.floor(now/60000)-Math.floor(r.updated/60000);
            if (elapsed>0) {
                const samples = history[r.i];
                samples.splice(0,Math.min(181,elapsed));
                while (samples.length < 180) samples.push(null);
                samples.push([0,0,0,0]);
            }
            r.duration += Math.round((now-r.updated)/1000);
            r.updated = now;
            const latest = history[r.i].at(-1);
            latest[0] += p.price;
            latest[1] += 23+r.i;
            latest[2]++;
            latest[3] += 12+r.i;
        }
        renderData();
        if (manual) toast(changed.length ? `已刷新 ${changed.length} 个直播间` : '采集已暂停');
    }
    let timer;
    window.liveRefreshTimer = () => {
        clearInterval(timer);
        if (settings.interval) timer = setInterval(() => {
            if (!document.hidden && $('roomTable') && !document.querySelector('#chart :focus, #chart :hover, #roomTable :focus') && !$('dialog').open) refresh();
        }, settings.interval*1000);
    };
    window.liveCommand = (id, op) => {
        if (op) { rooms[id].paused = op === 1; renderData(); }
        else refresh(id);
    };
    window.livePage = () => {
        $('page').innerHTML = `<div class="page-head live-head">
            <div class="row"><h1>直播监控</h1><span id="online"></span></div>
            <div class="actions"><span class="muted" id="updated"></span>
                <button class="btn" id="refresh" title="立即刷新" aria-label="立即刷新">${icon('refresh',16)}<span>立即刷新</span></button>
                <button class="btn" id="export" title="导出数据" aria-label="导出数据">${icon('download',16)}<span>导出数据</span></button></div></div>
            <div class="overview">
                <section class="trend" aria-label="三店实时趋势">
                    <div id="metrics"></div>
                    <div class="between chart-head"><div id="legend" aria-label="直播间曲线"></div><div id="periods"></div></div>
                    <div id="chart"></div>
                </section>
                <section class="hot">
                    <div class="between"><h2>商品热榜</h2><button class="text-btn" id="allProducts">查看全部 ${icon('right',14)}</button></div>
                    <div id="hotList"></div>
                </section>
            </div>
            <section class="room-card"><div class="between room-head"><h2>直播间明细</h2>
                <div class="actions"><div class="seg" id="roomView"></div><button id="toggleAll" class="btn small"></button></div></div>
                <div class="table-scroll"><table id="roomTable"></table></div>
            </section>`;
        renderData();
        $('refresh').onclick = () => {
            if (!matchMedia('(prefers-reduced-motion:reduce)').matches) $('refresh').firstElementChild.animate([{transform:'rotate(0)'},{transform:'rotate(360deg)'}], {duration:470});
            refresh(null,true);
        };
        $('export').onclick = () => csv(`直播监控_${ui.today}.csv`,[
            ['直播间',...columns.map(c=>c[0]),'更新时间'],
            ...rooms.map(r=>[r.name,...columns.map(([,fn,fmt])=>fmt(fn(r))),time(r.updated)])]);
        $('allProducts').onclick = allProducts;
        $('toggleAll').onclick = () => {
            if (expanded.size === rooms.length) expanded.clear();
            else rooms.forEach(r=>expanded.add(r.i));
            roomTable();
        };
    };
    document.addEventListener('click', event => {
        if (!event.target.closest('#roomTable, .overview, #roomView')) return;
        const node = event.target.closest('[data-metric],[data-period],[data-series],[data-room],[data-sort],[data-secondary],[data-detail]');
        if (!node) return;
        const {metric,period,series,room,sort,secondary,detail} = node.dataset;
        if (detail != null) return productDetail(+detail);
        if (room != null) {
            if (expanded.has(+room)) expanded.delete(+room);
            else expanded.add(+room);
        }
        if (sort != null) {
            const [id,index] = sort.split(',').map(Number);
            sorts[id] = {index,desc:sorts[id].index !== index || !sorts[id].desc};
        }
        if (secondary != null) state.secondary = +secondary === 1;
        if (room!=null || sort!=null || secondary!=null) {
            roomTable();
            if (room!=null) document.querySelector(`[data-room="${room}"] .meta`).focus({preventScroll:true});
            return;
        }
        if (metric!=null) state.metric = +metric;
        if (period!=null) state.minutes = +period;
        if (series!=null) {
            if (!state.selected.has(+series)) state.selected.add(+series);
            else if (state.selected.size>1) state.selected.delete(+series);
            else return toast('至少保留一个直播间');
        }
        drawOverview();
        if (!matchMedia('(prefers-reduced-motion:reduce)').matches) $('chart').animate([{opacity:.35,transform:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:240});
    });
})();
