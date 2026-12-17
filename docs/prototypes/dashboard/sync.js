(() => {
  const templates = {
    performance: {
      name: '直播小时业绩', icon: 'live', table: '直播小时明细', field: '成交额（元）',
      key: '店铺 / 日期 / 小时', column: '小时', scope: '今天', trigger: '归档后',
      rows: () => [
        ['09:00', '600', '680', '更新', '保留运营备注「追加预算」'],
        ['10:00', '—', '0', '新增', '本地成交额为 0'],
        ['11:00', '520', '520', '跳过', '仅运营备注有变化'],
        ['12:00', '420 / 450', '430', '冲突', '飞书有两条相同店铺、日期和小时的记录']
      ]
    },
    industry: {
      name: '商品总榜历史', icon: 'trophy', table: '女鞋榜单历史', field: '商品名称',
      key: '采集批次 / 名次', column: '名次', scope: '女鞋 总榜 近 7 天', trigger: '归档后',
      rows: () => window.ui.products.slice(0, 3).map(({name}, i) =>
        [`第 ${i + 1} 名`, '—', name, '新增', '保留历史批次'])
    },
    shifts: {
      name: '排班待核对', icon: 'users', table: '运营排班表', field: '班次',
      key: '飞书记录 ID', column: '人员', scope: '本月', trigger: '每天 08:30',
      rows: () => [
        ['小陈', '09:00–13:00', '09:00–14:00', '更新', '主播'],
        ['小林', '—', '14:00–18:00', '新增', '中控']
      ]
    },
    products: {
      name: '乘方商品', icon: 'box', table: '商品消耗明细', field: '整体消耗（元）',
      key: '店铺 / 日期 / 区间 / 商品 ID', column: '商品', scope: '近 3 天', trigger: '归档后',
      rows: () => window.ui.products.slice(0, 3).map(({name}, i) =>
        [name, ['1,200', '—', '880'][i], ['1,480', '960', '880'][i], ['更新', '新增', '跳过'][i], '商品统计'])
    }
  };
  const colors = { 新增: 'green', 更新: 'blue', 跳过: 'muted', 冲突: 'amber', 无效: 'muted' };
  const written = new Map();
  const rules = [];
  const history = [
    ['今天 12:15', '直播小时业绩', '归档后', '待确认', '1 行冲突'],
    ['今天 08:30', '排班待核对', '定时', '待核对', '2 个班次'],
    ['昨天 18:20', '商品总榜历史', '归档后', '已完成', '新增 200 行']
  ];
  const clean = text => String(text).replaceAll('\u00b7', ' ');
  const draft = (kind, scope) => {
    const t = templates[kind];
    const table = !scope && rules.some(r => r.table === t.table) ? t.table + ' 副本' : t.table;
    return { kind, scope: clean(scope || (kind === 'industry' ? t.scope : window.ui.stores[0] + ' ' + t.scope)),
      table, trigger: t.trigger, policy: '跟随来源', active: false, approved: false };
  };
  const direction = r => r.kind === 'shifts' ? `飞书 ${r.table} → 本地排班` : `本地归档 → 飞书 ${r.table}`;
  const field = (label, id, list, current, locked = false) => {
    const {esc} = window.ui;
    return `<label>${label}<select id="sync-${id}" ${locked ? 'disabled' : ''}>${[...new Set(list)].map(v =>
      `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>`;
  };
  const key = r => JSON.stringify([r.kind, r.table, r.scope]);
  const get = id => document.getElementById('sync-' + id);
  const refresh = () => { if (get('rules')) window.syncPage(); };

  function initRules() {
    if (!rules.length) {
      ['performance', 'industry', 'shifts'].forEach((kind, index) => rules.push({
        ...draft(kind), active: true, approved: true,
        result: ['待确认', '已完成', '待核对'][index], pending: [1, 0, 2][index]
      }));
    }
  }

  window.syncPage = () => {
    const {icon, esc, toast} = window.ui;
    initRules();
    const ruleRows = rules.map((r, index) => {
      const t = templates[r.kind];
      const toggle = r.active ? '暂停' : '启用';
      return `<tr data-rule="${index}">
        <td><div class="row"><span class="blue">${icon(t.icon, 22)}</span><div>
          <h3>${t.name}</h3><div class="small muted">${esc(direction(r))}</div></div></div></td>
        <td>${esc(r.scope)}</td>
        <td><span class="badge ${r.pending ? 'amber' : r.result === '已完成' ? 'green' : 'muted'}">${r.result}</span></td>
        <td>${r.active || r.trigger === '仅手动' ? esc(r.trigger) : r.approved ? '已暂停' : '未启用'}</td>
        <td class="${r.pending ? 'amber' : 'muted'}">${r.pending || '—'}</td>
        <td><div class="row">
          <button class="btn small" data-op="preview">${r.kind === 'shifts' && r.pending ? '核对' : '预览'}</button>
          <button class="btn small" data-op="edit" aria-label="编辑${t.name}" title="编辑规则">${icon('edit', 15)}</button>
          ${r.trigger !== '仅手动' ? `<button class="btn small" data-op="toggle">${toggle}</button>` : ''}
        </div></td></tr>`;
    }).join('');
    document.getElementById('page').innerHTML = `
      <div class="page-head"><h1>同步</h1><div class="actions">
        <button class="btn primary" id="sync-add">${icon('plus')}新建规则</button>
      </div></div>
      <div class="stack">
        <section class="glass pad stack" id="sync-rules">
          <div class="row between"><h2>同步规则</h2><span class="muted small">飞书多维表格</span></div>
          <div class="table-scroll"><table><thead><tr><th>规则</th><th>范围</th><th>最近结果</th><th>下次触发</th><th>待处理</th><th>操作</th></tr></thead>
            <tbody>${ruleRows}</tbody></table></div>
        </section>
        <section class="glass pad stack"><h2>运行记录</h2>
          <div class="table-scroll"><table><thead><tr><th>时间</th><th>规则</th><th>触发方式</th><th>结果</th><th>明细</th></tr></thead>
            <tbody>${history.map(row => `<tr>${row.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        </section>
      </div>`;
    get('add').onclick = () => edit(draft('products'));
    get('rules').onclick = event => {
      const op = event.target.closest('[data-op]');
      if (!op) return;
      const r = rules[Number(op.closest('[data-rule]').dataset.rule)];
      if (op.dataset.op === 'preview') return preview(r);
      if (op.dataset.op === 'edit') return edit({...r}, r);
      if (!r.approved) {
        toast('首次启用前请确认预览');
        return preview(r);
      }
      r.active = !r.active;
      refresh();
      toast(r.active ? '已启用同步规则' : '已暂停同步规则');
    };
  };

  window.openSync = (kind, scopeText, snapshot) => {
    initRules();
    let template = templates[kind];
    if (kind === 'industry' && snapshot) {
      template = {...template, name: snapshot.title + '历史',
        field: snapshot.merchant ? '店铺名称' : '商品名称',
        table: snapshot.merchant ? '女鞋商家榜历史' : template.table,
        rows: () => snapshot.items.map((name,i) => [`第 ${i+1} 名`, '—', name, '新增', '保留历史批次'])};
    }
    if (kind === 'products' && snapshot) {
      const plan = snapshot.category === '乘方计划';
      template = {...template, column:snapshot.category, table:plan?'计划消耗明细':'素材消耗明细',
        key:'店铺 / 日期 / 区间 / '+(plan?'计划':'素材')+' ID',
        rows: () => snapshot.items.map(({name,spend,shop,id},i) =>
          [name, [(spend*.89).toFixed(2), '—', spend.toFixed(2)][i%3], spend.toFixed(2),
            ['更新','新增','跳过'][i%3], window.ui.stores[shop]+'  '+id])};
    }
    edit({...draft(kind, scopeText), table: template.table, template, trigger: '仅手动'}, null, true);
  };

  function edit(r, prior, once = false) {
    const {esc, modal, closeModal, stores, toast} = window.ui;
    const t = r.template || templates[r.kind];
    const incoming = r.kind === 'shifts';
    const scopes = r.kind === 'industry' ? [t.scope, '女鞋 总榜 实时'] : stores.map(s => s + ' ' + t.scope);
    const title = once ? '同步到飞书' : prior ? '编辑规则' : '新建规则';
    const choices = incoming ? ['仅手动', '每天 08:30'] : ['仅手动', '归档后', '每天 08:30'];
    modal(title, `<div class="stack">
      <div class="fields">
        ${field('数据', 'type', once ? [t.name] : Object.values(templates).map(x => x.name), t.name, once || !!prior)}
        ${once ? `<label>范围<span style="color:var(--ink)">${esc(r.scope)}</span></label>` : field('范围', 'scope', [r.scope, ...scopes], r.scope)}
        ${field('飞书数据表', 'table', [t.table, t.table + ' 副本'], r.table)}
        ${field('触发方式', 'trigger', choices, r.trigger, once)}
      </div>
      <h3>字段匹配</h3>
      <div class="row between small"><span class="muted">匹配依据</span><span>${t.key}</span></div>
      <div class="row between small"><span>${t.field}</span>
        ${incoming ? '先核对再导入' : r.kind === 'industry' ? '仅首次写入' :
          field('', 'policy', ['跟随来源', '仅首次写入'], r.policy)}
      </div>
      ${incoming ? '' : '<div class="row between small"><span>运营备注</span><span>保留人工填写</span></div>'}
      <div class="muted small">${incoming ? '飞书排班 → 本地待核对版本' : '可读取，写入待验证'}</div>
    </div>`, `<button class="btn" id="sync-cancel">取消</button>
      <button class="btn primary" id="sync-next">${once ? '预览差异' : '保存并预览'}</button>`);
    get('type').onchange = e => edit(draft(Object.keys(templates).find(k => templates[k].name === e.target.value)));
    get('cancel').onclick = closeModal;
    get('next').onclick = () => {
      Object.assign(r, { scope: get('scope')?.value || r.scope, table: get('table').value,
        trigger: get('trigger').value, policy: get('policy')?.value || r.policy });
      if (once) return preview(r);
      if (rules.some(x => x !== prior && x.table === r.table)) return toast('此表已绑定规则，请选择其他表或编辑原规则');
      if (!prior || key(r) !== key(prior) || r.policy !== prior.policy) {
        Object.assign(r, { active: false, approved: false, pending: 0, result: '待确认' });
      }
      if (r.trigger === '仅手动') r.active = false;
      if (prior) Object.assign(prior, r);
      else rules.unshift(r);
      refresh();
      preview(prior || r);
    };
  }

  function preview(r) {
    const {esc, modal, closeModal, icon} = window.ui;
    const t = r.template || templates[r.kind];
    const incoming = r.kind === 'shifts';
    const applied = written.get(key(r)) || new Set();
    const rows = t.rows().map(([id, before, after, action, reason]) => {
      if (action === '更新' && r.policy === '仅首次写入') return [id, before, after, '跳过', '已有记录不覆盖'];
      if (applied.has(r.template && r.kind==='products' ? reason : id)) return [id, after, after, '跳过', '已确认'];
      return [id, before, after, action, reason];
    });
    const count = action => rows.filter(row => row[3] === action).length;
    const changes = count('新增') + count('更新');
    const pending = count('冲突');
    const summary = Object.keys(colors).map(action =>
      `<span class="badge ${colors[action]}">${action} ${count(action)}</span>`).join('');
    const confirm = !changes ? '完成' : incoming ? `核准 ${changes} 个班次` : `确认同步 ${changes} 行`;
    modal(incoming ? '核对排班' : '同步预览', `<div class="stack">
      <h3>${t.name}</h3><div class="muted small">${esc(r.scope)}<br>${esc(direction(r))}</div>
      <div class="row" style="flex-wrap:wrap">${summary}</div>
      <div class="table-scroll"><table><thead><tr><th>${t.column}</th><th>原值</th><th>${t.field}</th><th>操作</th></tr></thead>
        <tbody>${rows.map(([id, before, after, action, reason], i) => `
          <tr><td>${esc(id)}</td><td>${esc(before)}</td><td>${esc(after)}</td>
            <td><button class="btn small ${colors[action]}" data-diff="${i}" aria-expanded="false">${action} ${icon('down', 12)}</button></td></tr>
          <tr hidden><td colspan="4" class="small muted">${esc(reason)}</td></tr>`).join('')}
        </tbody></table></div>
      ${pending ? '<div class="small amber">冲突行保留，等待核对</div>' : ''}
    </div>`, `<button class="btn" id="sync-back">返回</button>
      <button class="btn primary" id="sync-confirm">${confirm}</button>`);
    document.querySelectorAll('#dialog [data-diff]').forEach(button => {
      button.onclick = () => {
        const detail = button.closest('tr').nextElementSibling;
        detail.hidden = !detail.hidden;
        button.setAttribute('aria-expanded', String(!detail.hidden));
      };
    });
    get('back').onclick = () => rules.includes(r) ? closeModal() : edit(r, null, true);
    get('confirm').onclick = () => {
      rows.filter(row => ['新增', '更新'].includes(row[3])).forEach(row => applied.add(r.template && r.kind==='products' ? row[4] : row[0]));
      written.set(key(r), applied);
      const result = pending ? '部分完成' : '已完成';
      const message = `已确认 ${changes} ${incoming ? '个班次' : '行'}${pending ? '，' + pending + ' 行待核对' : ''}`;
      rules.filter(x => key(x) === key(r) && x.policy === r.policy).forEach(x => Object.assign(x, {result, pending, approved: true}));
      if (!changes) { refresh(); return closeModal(); }
      const time = new Date().toLocaleTimeString('zh-CN', {timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit'});
      history.unshift(['今天 ' + time, t.name, '手动', result, message]);
      refresh();
      modal(result, `<div class="stack"><h3>${message}</h3><div class="muted small">${esc(direction(r))}</div></div>`,
        '<button class="btn" id="sync-again">重新预览</button><button class="btn primary" id="sync-done">完成</button>');
      get('again').onclick = () => preview(r);
      get('done').onclick = closeModal;
    };
  }
})();
