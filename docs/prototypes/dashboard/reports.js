(() => {
    const { $, icon, money, number, esc, today, stores, products, productMeta, modal, csv, download, time } = ui;
    const shift = (date, days) => new Date(Date.parse(date) + days*86400000).toISOString().slice(0,10);
    const dates = Array.from({length:7},(_,i) => shift(today,-i));
    const archives = new Map(dates.map(archive => [archive,{start:shift(archive,-2),end:archive,version:0}]));
    const filter = {date:today, store:-1, query:'', view:0, descending:true, detail:0, closed:false, selected:null};
    const views = ['总览','商品素材','乘方数据'];
    const boardNames = ['总榜','搜索榜','直播榜','商品卡榜','达人带货榜','短视频榜','实时爆品挖掘榜','退后购买榜','同行低退榜'];
    const periods = ['实时','近 1 天','近 7 天','近 30 天'];
    const rank = {merchant:false,board:0,periods:{merchant:2},batch:0};
    const batches = new Map();
    const options = (list,current) => list.map((item,i)=>`<option value="${i}" ${i===current?'selected':''}>${item}</option>`).join('');
    const segmented = (list,current) => list.map((name,i)=>`<button data-tab="${i}" class="${current===i?'active':''}" aria-pressed="${current===i}">${name}</button>`).join('');
    function toolbar(name,kind) {
        return `<div class="page-head"><h1>${name}</h1><div class="actions">
            <button class="btn" id="push">${icon('sync',17)}同步到飞书</button>${collection.buttons(kind)}</div></div>
            <div id="collectOptions"></div>`;
    }
    function connect(kind, scope, done, snapshot) {
        $('push').onclick = () => openSync(kind,scope,snapshot);
        collection.bind(kind,scope,done);
    }

    const shopLabels = ['官方','鞋类','女鞋'];
    const cuts = ['上脚实拍','冬季上新','穿搭合集','开箱','试穿对比','通勤穿搭','细节展示','室内实拍','新品试穿'];
    const narrow = matchMedia('(max-width: 970px)');
    let listed = [];
    function productData(shop, date = filter.date, plans = false) {
        const day = Math.floor(Date.parse(date)/86400000);
        const version = archives.get(date)?.version || 0;
        const count = plans ? 9 : 13+(day*(shop+2)+shop*3+version)%7;
        return Array.from({length:count},(_,j)=>{
            const p = products[(j+[0,3,6][shop])%products.length];
            const material = String(728001512650124 + shop*17903 + j*2581);
            const id = plans ? '85'+material.slice(2) : material;
            const title = plans ? p.name+' 日常推广' : p.name+' '+(j<9?cuts[p.i]:'直播切片');
            const spend = Math.round((plans ? 4320 : 2830) * (.97-shop*.14) * Math.pow(.79,j)
                * (.90 + ((day*3+j*11+shop*5+version)%17)/100)*100)/100;
            const value = Math.round(spend*(2.6+((day*23+j*193+shop*70)%428)/100));
            return {p,name:title,id,shop,spend,value,roi:(value/spend).toFixed(2),plans:1+(p.i+shop+3)%5,
                source:j>=9?'直播切片':(j+shop)%3===1?'达人授权':'自主上传',created:shift(date,-(j+2*shop+1)*3),
                clock:String(10+(j*5+shop)%11)+':'+String((34+j*19+shop)%60).padStart(2,'0')};
        });
    }
    const currency = value => value.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
    const activeShops = () => filter.store < 0 ? [0,1,2] : [filter.store];
    function scope() {
        const {start,end} = archives.get(filter.date);
        return `${stores[filter.store] || '全部店铺'}  ${start} 至 ${end}  归档于 ${filter.date}`;
    }
    function currentItems() {
        return activeShops().flatMap(i=>productData(i,filter.date,filter.view===2))
            .sort((a,b)=>b.spend-a.spend)
            .filter(row=>[row.name,row.id,row.p.id].some(value=>value.includes(filter.query.trim())));
    }
    function shopFilters() {
        const stats = [-1,0,1,2].map(shop=>{
            const list = shop < 0 ? [0,1,2] : [shop];
            const count = date => list.reduce((sum,i)=>sum+productData(i,date).length,0);
            const n = count(filter.date);
            const diff = n-count(shift(filter.date,-1));
            return {shop,name:shopLabels[shop] || '全部',count:n,diff,delta:diff>0?'+'+diff:diff===0?'—':String(diff)};
        });
        $('workspaceTools').innerHTML = `<div class="shops">
            <div class="shop-line"><span>店铺</span><span>素材</span><span>较昨日</span></div>
            ${stats.map(s=>`<button class="shop-line" aria-pressed="${s.shop===filter.store}" title="${stores[s.shop] || '全部店铺'}" data-shop="${s.shop}">
                <span>${s.name}</span><span>${s.count}</span><small class="${s.diff>0?'green':s.diff<0?'red':'muted'}">${s.delta}</small>
            </button>`).join('')}</div>`;
        $('shopSelect').innerHTML = stats.map(s=>`<option value="${s.shop}" ${s.shop===filter.store?'selected':''}>${s.name}  ${s.count}  ${s.delta}</option>`).join('');
        function changeShop(shop) {
            filter.store=Number(shop);
            filter.selected=null;
            shopFilters();
            tableRows();
        }
        $('workspaceTools').querySelectorAll('button').forEach(b=>b.onclick=()=>changeShop(b.dataset.shop));
        $('shopSelect').onchange=e=>changeShop(e.target.value);
    }
    function tableRows() {
        const all = currentItems();
        const plans = filter.view===2;
        const visible = filter.view===0 ? all.slice(0,5) : all;
        listed = filter.descending ? visible : [...visible].reverse();
        if (!listed.some(r=>r.id===filter.selected)) filter.selected=listed[0]?.id;
        const total = listed.reduce((s,r)=>s+r.spend,0);
        const sort = filter.descending?'descending':'ascending';
        $('qTable').innerHTML = `<thead><tr><th></th><th>${plans?'乘方计划':'商品素材'}</th><th>店铺</th>
            <th>${plans?'关联商品':'来源 / 创建时间'}</th>
            <th class="num" aria-sort="${sort}"><button id="orderSpend">整体消耗（元）${icon(filter.descending?'down':'up',14)}</button></th>
            </tr></thead><tbody>${listed.map((r,i)=>`<tr data-product="${r.id}" aria-selected="${filter.selected===r.id}">
                <td>${filter.descending?i+1:listed.length-i}</td>
                <td><button class="product-meta" title="${r.name}">${productMeta({...r.p,name:r.name},r.id)}</button></td>
                <td>${shopLabels[r.shop]}</td>
                <td>${plans?'1 件':`${r.source}<small>${r.created}</small>`}</td>
                <td class="num">${currency(r.spend)}</td></tr>`).join('') ||
            '<tr><td colspan="5" class="empty-list">没有匹配的记录</td></tr>'}</tbody>`;
        $('qCount').innerHTML = `<span>${filter.view===0&&listed.length?'消耗前 '+listed.length+' 条':'共 '+listed.length+' 条'}</span>
            <span>合计　<b>¥${currency(total)}</b></span>`;
        $('orderSpend').onclick = () => { filter.descending = !filter.descending; tableRows(); };
        $('qTable').querySelectorAll('[data-product]').forEach((row,i)=>{
            row.onclick=()=>{
                row.querySelector('button').focus({preventScroll:true});
                inspect(i,true);
            };
            row.onkeydown=e=>{
                if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
                e.preventDefault();
                const next = i+(e.key==='ArrowUp'?-1:1);
                if (listed[next]) {
                    inspect(next,true);
                    if(!narrow.matches) $('qTable').querySelectorAll('.product-meta')[next].focus();
                }
            };
        });
        $('archiveExport').onclick = () => download(`${views[filter.view]}_${filter.date}.json`,JSON.stringify({
            shop:stores[filter.store]||'全部店铺',archive:filter.date,...archives.get(filter.date),rows:listed
        },null,2));
        $('push').onclick = () => openSync('products',views[filter.view]+'  '+scope(),{items:listed,category:plans?'乘方计划':'商品素材'});
        $('push').disabled = $('archiveExport').disabled = !listed.length;
        $('showDetails').disabled = !listed.length;
        inspect(listed.findIndex(r=>r.id===filter.selected));
    }
    function details(r,tab) {
        const {start,end}=archives.get(filter.date);
        const days = Math.round((Date.parse(end)-Date.parse(start))/86400000)+1;
        const buckets = Math.min(30,days);
        const audience = ['精致妈妈','资深中产','新锐白领','小镇青年','都市蓝领','Z 世代','小镇中老年','都市银发'];
        const share = [24,21,19,13,9,6,5,3];
        const weights=Array.from({length:buckets},(_,i)=>[24,41,35,17,33,26,18][(i+r.p.i)%7]);
        const sum = weights.reduce((a,b)=>a+b);
        const dates=weights.map((w,i)=>{
            const first=Math.floor(i*days/buckets);
            const last=Math.floor((i+1)*days/buckets)-1;
            const label=shift(start,first).slice(5).replace('-','/')+(last>first?'–'+shift(start,last).slice(5).replace('-','/'):'');
            const before=weights.slice(0,i).reduce((a,b)=>a+b,0);
            const amount=total=>(Math.round(total*100*(before+w)/sum)-Math.round(total*100*before/sum))/100;
            return {label,spend:amount(r.spend),value:amount(r.value)};
        });
        if (tab===0) return `<div class="daily"><div><span>日期</span><span>消耗（元）</span><span>成交（元）</span></div>
            ${dates.map(d=>`<div><span>${d.label}</span><span>${currency(d.spend)}</span><span>${currency(d.value)}</span></div>`).join('')}</div>`;
        if(tab===1) return `<div class="audience">${audience.map((name,i)=>{
            const v=share[(i+r.p.i)%8];
            return `<div><span>${name}</span><i><b style="width:${v*100/24}%"></b></i><span>${v}%</span></div>`;
        }).join('')}</div>`;
        return `<div class="plan-list">${Array.from({length:r.plans},(_,i)=>`<div><span>${r.p.name} ${['日常推广','大促','搜索','直播间','新品'][i]}</span><small>目标 ROI 3.50</small></div>`).join('')}</div>`;
    }
    function inspect(index, reveal=false) {
        const r=listed[index];
        const panel=$('inspector');
        if(reveal) filter.closed=false;
        panel.hidden=!r||filter.closed||narrow.matches;
        if(panel.hidden) panel.replaceChildren();
        $('showDetails').setAttribute('aria-pressed',!panel.hidden);
        if(!r) return;
        filter.selected=r.id;
        $('qTable').querySelectorAll('tr[data-product]').forEach(row=>row.setAttribute('aria-selected',row.dataset.product===r.id && !filter.closed));
        if(panel.hidden && !reveal) return;
        const title=filter.view===2?'计划详情':'素材详情';
        const body=`<div class="inspect-body">
            <div class="product-shot">${ui.photo(r.p.i)}<div><h3>${r.p.name}</h3><span>${stores[r.shop]}</span>
                <button id="copyID" title="复制商品 ID">${r.p.id} ${icon('copy',13)}</button></div></div>
            <dl class="facts">
                <div><dt>${filter.view===2?'投放状态':'素材来源'}</dt><dd>${filter.view===2?'投放中':r.source}</dd></div>
                <div><dt>创建时间</dt><dd>${r.created}  ${r.clock}</dd></div>
                <div><dt>整体消耗</dt><dd>¥${currency(r.spend)}</dd></div>
                <div><dt>成交金额</dt><dd>¥${currency(r.value)}</dd></div>
                <div><dt>支付 ROI</dt><dd>${r.roi}</dd></div>
            </dl>
            <div class="line-tabs" id="pTabs">${segmented(['消耗与成交','八大人群','关联计划'],filter.detail)}</div>
            <div id="analysis">${details(r,filter.detail)}</div>
        </div>`;
        if(narrow.matches) modal(title,body);
        else {
            panel.innerHTML=`<div class="inspect-head"><h2>${title}</h2><div class="actions">
                <button class="plain" id="prevItem" title="上一条" aria-label="上一条" ${index===0?'disabled':''}>${icon('up',16)}</button>
                <button class="plain" id="nextItem" title="下一条" aria-label="下一条" ${index===listed.length-1?'disabled':''}>${icon('down',16)}</button>
                <button class="plain" id="closePanel" title="关闭详情" aria-label="关闭详情">${icon('close',16)}</button>
            </div></div>${body}`;
            $('closePanel').onclick=()=>{ filter.closed=true; inspect(index); };
            const move = delta=>{
                inspect(index+delta);
                $('qTable').querySelector('[aria-selected=true]').scrollIntoView({block:'nearest'});
            };
            $('prevItem').onclick=()=>move(-1);
            $('nextItem').onclick=()=>move(1);
        }
        $('copyID').onclick=async()=>{
            try { await navigator.clipboard.writeText(r.p.id); ui.toast('已复制商品 ID'); }
            catch { const selection=getSelection(); selection.selectAllChildren($('copyID')); }
        };
        $('pTabs').querySelectorAll('button').forEach((btn,i)=>btn.onclick=()=>{
            filter.detail=i;
            chooseTab('pTabs',i);
            $('analysis').innerHTML=details(r,i);
        });
    }
    function chooseTab(id,i) {
        $(id).querySelectorAll('button').forEach((btn,j)=>{
            btn.classList.toggle('active',j===i);
            btn.setAttribute('aria-pressed',j===i);
        });
    }
    window.findProduct = id => {
        Object.assign(filter,{query:id,view:1,store:-1,closed:false,detail:0});
        location.hash='products';
    };
    narrow.addEventListener('change',()=>{
        if(!$('qTable')) return;
        if($('dialog').open && $('dialog').querySelector('#pTabs')) ui.closeModal();
        tableRows();
    });
    window.productsPage = () => {
        const allDates=[...archives.keys()].sort().reverse();
        const {start,end}=archives.get(filter.date);
        $('page').innerHTML=`${toolbar('乘方商品','products')}
            <div class="ledger">
            <div class="ledger-list">
                <div class="ledger-top">
                    <div id="qTabs" class="line-tabs">${segmented(views,filter.view)}</div>
                    <div class="actions"><label class="search">${icon('search',15)}<input type="search" id="qSearch" aria-label="搜索名称或 ID" placeholder="搜索名称或 ID" value="${esc(filter.query)}"></label>
                    <button class="plain" id="showDetails" title="切换详情" aria-label="切换详情">${icon('panel',17)}</button></div>
                </div>
                <div class="ledger-filters">
                    <select id="shopSelect" aria-label="店铺"></select>
                    <label class="archive">${icon('calendar',15)}<span>归档</span><select id="archive" aria-label="归档日期">${options(allDates,allDates.indexOf(filter.date))}</select></label>
                    <span class="date-range">采集区间　${start.slice(5).replace('-','/')} – ${end.slice(5).replace('-','/')}</span>
                    <button id="archiveExport" class="text-btn" title="导出归档 JSON">${icon('download',15)}导出</button>
                </div>
                <div class="table-scroll"><table id="qTable"></table></div>
                <div id="qCount"></div>
            </div>
            <aside id="inspector"></aside>
            </div>`;
        shopFilters();
        $('showDetails').onclick=()=>{
            filter.closed=!filter.closed;
            inspect(listed.findIndex(r=>r.id===filter.selected),narrow.matches);
        };
        $('qTabs').querySelectorAll('button').forEach((btn,i)=>btn.onclick=()=>{
            filter.view=i;
            filter.selected=null;
            chooseTab('qTabs',i);
            tableRows();
        });
        $('archive').onchange = () => { filter.date=allDates[+$('archive').value]; window.productsPage(); };
        $('qSearch').oninput = () => { filter.query=$('qSearch').value; tableRows(); };
        collection.bind('products',scope(),({start,end,archive})=>{
            archives.set(archive,{start,end,version:(archives.get(archive)?.version||0)+1});
            filter.date=archive;
            if(ui.current()==='products') window.productsPage();
        });
        tableRows();
    };
    const boardKey = () => rank.merchant ? 'merchant' : rank.board;
    function boardInfo() {
        const period = rank.periods[boardKey()] ?? 0;
        const title = rank.merchant ? '商家总榜' : boardNames[rank.board];
        const key = boardKey()+'-'+period;
        if (!batches.has(key)) batches.set(key,[today,shift(today,-1),shift(today,-2)].map((date,seed) => ({date,time:'09:30',seed})));
        const records = batches.get(key);
        const entry = records[rank.batch];
        const end = shift(entry.date,period ? -1 : 0);
        const range = period>1 ? shift(end,period===2 ? -6 : -29)+' 至 '+end : end;
        const scope = `女鞋 ${title} ${periods[period]} ${range} ${entry.time}`;
        return {key,period,title,records,range,scope};
    }
    window.industryPage = () => {
        const {period,title,records,range,scope} = boardInfo();
        const merchants = ['小森鞋履旗舰店',stores[0],'青禾女鞋店','栗子手作鞋铺',stores[1],'南山鞋坊','时雨鞋履店',stores[2],'白榆商店'];
        const shiftBy = (period+(rank.merchant?0:rank.board)+records[rank.batch].seed)%products.length;
        const rows = products.map((_,i)=>{
            const index = (i+shiftBy)%products.length;
            const p = products[index];
            const sales = Math.round((rank.merchant?45000:4300)*(1-i*.095)*[1,1.35,7.24,23.81][period]);
            return [i+1,rank.merchant ? merchants[index] : p.name,rank.merchant ? '店铺 0'+(index+1) : p.id,sales,Math.round(sales*(rank.merchant?96:p.price)),[3,0,-2,1,2,-1,5,1,-3][index],p];
        });
        const headings = ['排名',rank.merchant?'店铺':'商品','销量','成交金额','排名变化'];
        $('page').innerHTML = `${toolbar('行业榜单','industry')}
            <section class="glass pad stack">
                <div class="between report-tools"><div class="seg" id="kind">${segmented(['商品榜单','商家榜单'],+rank.merchant)}</div>
                <span class="muted">鞋靴箱包　/　鞋靴　/　女鞋</span></div>
                <div class="actions">
                    ${rank.merchant ? '<span class="badge blue">商家总榜 经营载体不限</span>' : `<select id="board" aria-label="榜单">${options(boardNames,rank.board)}</select>`}
                    <select id="period" aria-label="统计周期" ${!rank.merchant&&rank.board===6?'disabled':''}>
                        ${periods.map((s,i)=>`<option value="${i}" ${period===i?'selected':''} ${rank.merchant&&i===0?'disabled':''}>${s}</option>`).join('')}
                    </select><span class="muted">${range}</span>
                </div></section>
            <section class="glass report"><div class="between report-tools">
                <div class="actions"><h2>采集记录</h2><select id="batch" aria-label="历史记录">${options(records.map(r=>r.date+' '+r.time),rank.batch)}</select></div>
                <div class="actions"><button class="btn" id="rankCsv">${icon('download',15)}导出 CSV</button><button class="btn" id="rankJson">导出 JSON</button></div></div>
                <div class="table-scroll"><table><thead><tr>${headings.map((h,i)=>`<th class="${i>1?'num':''}">${h}</th>`).join('')}</tr></thead>
                <tbody>${rows.map(([n,name,id,sales,value,delta,p])=>`<tr>
                    <td><span class="rank-id ${n<=3?'amber':''}">${n}</span></td>
                    <td>${rank.merchant?name:`<button data-sku="${p.id}" class="product-meta">${productMeta(p,id)}</button>`}</td>
                    <td class="num">${number(sales)}</td><td class="num"><b>${money(value)}</b></td>
                    <td class="num ${delta>0?'green':'muted'}">${delta ? (delta>0?'↑ ':'↓ ')+Math.abs(delta):'—'}</td>
                </tr>`).join('')}</tbody></table></div>
            </section>`;
        $('kind').querySelectorAll('button').forEach((b,i) => b.onclick = () => { rank.merchant=!!i; rank.batch=0; window.industryPage(); });
        if ($('board')) $('board').onchange = e => { rank.board=+e.target.value; rank.batch=0; window.industryPage(); };
        $('period').onchange = e => { rank.periods[boardKey()]=+e.target.value; rank.batch=0; window.industryPage(); };
        $('batch').onchange = e => { rank.batch=+e.target.value; window.industryPage(); };
        document.querySelectorAll('[data-sku]').forEach(b=>b.onclick = () => window.findProduct(b.dataset.sku));
        const data = rows.map(row=>row.slice(0,-1));
        const labels = [headings[0],headings[1],'编号',...headings.slice(2)];
        $('rankCsv').onclick = () => csv(`女鞋${title}_${records[rank.batch].date}.csv`,[labels,...data]);
        $('rankJson').onclick = () => download(`女鞋${title}_${records[rank.batch].date}.json`,JSON.stringify({scope,labels,rows:data},null,2));
        connect('industry',scope,() => {
            records.unshift({date:today,time:time(),seed:records.length});
            if (records===boardInfo().records) {
                rank.batch=0;
                if (ui.current()==='industry') window.industryPage();
            }
        }, {merchant:rank.merchant,title,items:rows.map(row=>row[1])});
    };
})();
