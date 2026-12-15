(() => {
    const { $, icon, money, number, esc, today, stores, products, productMeta, modal, csv, download, time } = ui;
    const shift = (date, days) => new Date(Date.parse(date) + days*86400000).toISOString().slice(0,10);
    const dates = Array.from({length:7},(_,i) => shift(today,-i));
    const archives = new Map(dates.map(archive => [archive,{start:shift(archive,-2),end:archive,version:0}]));
    const filter = {date:today, store:0, query:'', view:0, descending:true};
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
    function productData(shop, date = filter.date) {
        const seed = +date.slice(-2) + shop*7 + (archives.get(date)?.version || 0);
        return products.map(p => {
            const spend = Math.round((1975-p.i*172) * (1-shop*.14) + ((seed*81 + p.i*331)%463));
            const value = Math.round(spend*(2.6+((seed*23+p.i*193)%428)/100));
            return {...p,spend,value,roi:(value/spend).toFixed(2),materials:9+(seed*71+p.i*13)%35,plans:1+(seed+p.i*5)%7};
        });
    }
    function scope() {
        const {start,end} = archives.get(filter.date);
        return `${stores[filter.store]}  ${start} 至 ${end}  归档于 ${filter.date}`;
    }
    function tableRows() {
        const list = productData(filter.store).filter(p => (p.name+p.id).includes(filter.query.trim()))
            .sort((a,b) => (a.spend-b.spend)*(filter.descending?-1:1));
        $('qCount').textContent = `${list.length} 件商品`;
        const dimension = [
            ['商品','商品素材','乘方计划'],
            ['商品素材','素材形式','在投素材'],
            ['乘方计划','计划状态','目标 ROI']
        ][filter.view];
        $('qTable').innerHTML = `<thead><tr><th>${dimension[0]}</th><th class="num">${dimension[1]}</th><th class="num">${dimension[2]}</th>
            <th class="num"><button id="orderSpend" class="blue">整体消耗 ${filter.descending?'↓':'↑'}</button></th><th class="num">成交金额</th><th class="num">支付 ROI</th>
            <th></th></tr></thead><tbody>${list.map(p => {
                const values = [
                    [p.id,p.materials+' 条',p.plans+' 个'],
                    [`主推素材  ${p.id}01`,p.i%2?'短视频':'商品卡',p.materials-3+' 条'],
                    [`乘方计划  ${p.id}06`,`<span class="badge ${p.i===6?'amber':'green'}">${p.i===6?'已暂停':'投放中'}</span>`, '3.50']
                ][filter.view];
                return `<tr data-product="${p.i}"><td><button class="product-meta">${productMeta(p,values[0])}</button></td>
                    <td class="num">${values[1]}</td><td class="num">${values[2]}</td>
                    <td class="num"><b>${money(p.spend)}</b></td><td class="num">${money(p.value)}</td><td class="num green">${p.roi}</td>
                    <td class="num"><button class="text-btn">查看详情${icon('right',14)}</button></td></tr>`;
            }).join('') || '<tr><td colspan="7" class="muted">没有匹配的商品</td></tr>'}</tbody>`;
        $('orderSpend').onclick = () => { filter.descending=!filter.descending; tableRows(); };
        $('qTable').querySelectorAll('[data-product]').forEach(row => row.onclick = () => {
            productPanel(list.find(p=>p.i===+row.dataset.product));
        });
        $('archiveExport').onclick = () => download(`乘方商品_${filter.date}.json`,JSON.stringify({
            shop:stores[filter.store], archive:filter.date,...archives.get(filter.date),products:list
        },null,2));
    }
    function productPanel(p,tab=0) {
        const {start,end} = archives.get(filter.date);
        const audience = ['精致妈妈','资深中产','新锐白领','小镇青年','都市蓝领','Z 世代','小镇中老年','都市银发'];
        const share = [24,21,19,13,9,6,5,3];
        const days = (Date.parse(end)-Date.parse(start))/86400000+1;
        const buckets = Math.min(30,days);
        const rows = tab === 0 ? Array.from({length:buckets},(_,i) => {
            const first = Math.floor(i*days/buckets), last = Math.floor((i+1)*days/buckets)-1;
            const weight = n => n*(n+2*buckets-1);
            const share = weight(i+1)/weight(buckets);
            const before = weight(i)/weight(buckets);
            const part = total => money(Math.round(total*share)-Math.round(total*before));
            return [first===last ? shift(start,first) : shift(start,first)+' 至 '+shift(start,last), (share-before)*100,part(p.spend),part(p.value)];
        }) : audience.map((label,i) => [label,share[(i+p.i)%8],share[(i+p.i)%8]+'%']);
        modal(p.name,`<div class="stack">
            <div class="item-head between"><div class="product-meta">${productMeta(p,stores[filter.store])}</div><strong>${money(p.spend)}</strong></div>
            <div class="between"><div id="pTabs" class="seg">${segmented(['消耗与成交','八大人群','关联计划'],tab)}</div>
                <span class="small muted">${p.materials} 条素材　${p.plans} 个计划</span></div>
            <div class="table-scroll"><table><thead><tr>${(tab===2 ? ['计划','消耗','目标 ROI'] : tab ? ['人群','分布','占比'] : ['日期','消耗占比','消耗','成交金额']).map(h=>`<th>${h}</th>`).join('')}</tr></thead>
            <tbody>${tab===2 ? Array.from({length:p.plans},(_,i)=>`<tr><td>${p.name} 计划 ${i+1}</td><td>${money(p.spend/p.plans)}</td><td>3.50</td></tr>`).join('') :
                rows.map(([name,v,...rest]) => `<tr><td>${name}</td><td><div class="meter"><i style="width:${v}%"></i></div></td>${rest.map(k=>`<td>${k}</td>`).join('')}</tr>`).join('')}
            </tbody></table></div></div>`);
        $('pTabs').querySelectorAll('button').forEach((button,i)=>button.onclick = () => productPanel(p,i));
    }
    function bindProducts() {
        connect('products',scope(),({start,end,archive}) => {
            archives.set(archive,{start,end,version:(archives.get(archive)?.version||0)+1});
            filter.date = archive;
            if (ui.current()==='products') window.productsPage();
        }, {items:productData(filter.store)});
    }
    window.findProduct = id => {
        filter.query=id;
        filter.view=0;
        location.hash='products';
    };
    window.productsPage = () => {
        const allDates = [...archives.keys()].sort().reverse();
        $('page').innerHTML = `${toolbar('乘方商品','products')}
        <div class="shop-grid">${stores.map((s,i)=>{
            const n = productData(i).reduce((sum,p)=>sum+p.materials,0);
            const diff = n-productData(i,shift(filter.date,-1)).reduce((sum,p)=>sum+p.materials,0);
            return `<button class="glass shop ${i===filter.store?'chosen':''}" aria-pressed="${i===filter.store}">
                <div class="between"><span>${s}</span>${icon(i===filter.store?'check':'store',19)}</div>
                <div class="row"><strong>${n}</strong><span class="muted">条素材</span><span class="${diff>0?'green':'amber'}">较昨日 ${diff>0?'+':''}${diff}</span></div></button>`;
        }).join('')}</div>
        <section class="glass report">
            <div class="between report-tools"><div class="seg" id="qTabs">${segmented(views,filter.view)}</div>
            <div class="actions">
                <select id="archive" aria-label="归档日期">${options(allDates,allDates.indexOf(filter.date))}</select>
                <label class="search">${icon('search',16)}<input type="search" id="qSearch" placeholder="搜索商品名称或 ID" value="${esc(filter.query)}"></label>
                <button class="btn icon" id="archiveExport" aria-label="导出归档 JSON" title="导出归档 JSON">${icon('download',16)}</button>
            </div></div>
            <div class="between muted small report-meta"><span id="qCount"></span>
            <span>采集区间　${archives.get(filter.date).start} 至 ${archives.get(filter.date).end}</span></div>
            <div class="table-scroll"><table id="qTable"></table></div>
        </section>`;
        document.querySelectorAll('.shop').forEach((btn,i) => btn.onclick = () => { filter.store=i; window.productsPage(); });
        $('qTabs').querySelectorAll('button').forEach((btn,i) => btn.onclick = () => {
            filter.view=i;
            $('qTabs').querySelectorAll('button').forEach((b,n) => {
                b.classList.toggle('active',n===i);
                b.setAttribute('aria-pressed',n===i);
            });
            tableRows();
        });
        $('archive').onchange = () => { filter.date=allDates[+$('archive').value]; window.productsPage(); };
        $('qSearch').oninput = () => { filter.query=$('qSearch').value; tableRows(); };
        tableRows();
        bindProducts();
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
