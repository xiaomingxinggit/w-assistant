function createAudienceTrend(make, selection, state) {
    const dimensions = new Map([
        ['user_group_label_name', '人群类型'], ['age', '年龄'], ['gender', '性别'],
        ['province_name', '省份'], ['city_name', '城市']
    ]);
    const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
    const percentage = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
    const dayColors = ['--audience-day-first', '--audience-day-middle', '--audience-day-last'];
    const colorDay = (element, index) => element.style.setProperty('--audience-day-color', 'var(' + dayColors[index] + ')');
    const shareText = share => share == null ? '—' : share > 0 && share < 0.005 ? '<0.01%' : percentage.format(share) + '%';
    const panel = make('section', null, 'qc-trend qc-trend-panel qc-audience-panel');
    panel.setAttribute('aria-label', '人群分布');
    const controls = make('div', null, 'qc-audience-controls');
    const options = make('div', null, 'qc-trend-tabs');
    options.setAttribute('role', 'group');
    options.setAttribute('aria-label', '人群分布维度');
    state.dimension ??= 'user_group_label_name';
    state.page ??= 0;
    for (const [value, label] of dimensions) {
        const button = make('button', label);
        button.type = 'button';
        button.value = value;
        button.addEventListener('click', () => {
            if (state.dimension === value) return;
            state.dimension = value;
            resetFilter();
        });
        options.append(button);
    }
    const metric = make('select', null, 'qc-audience-metric');
    metric.setAttribute('aria-label', '人群指标');
    for (const [value, label] of qianchuanAudienceMetrics) {
        const option = make('option', label);
        option.value = value;
        metric.append(option);
    }
    metric.value = state.metric ?? qianchuanAudienceMetrics[0][0];
    metric.addEventListener('change', () => {
        state.metric = metric.value;
        resetFilter();
    });
    controls.append(make('h5', '人群分布'), options, metric);

    const status = make('p', null, 'qc-trend-status');
    status.setAttribute('role', 'status');
    const legend = make('ul', null, 'qc-audience-legend');
    legend.setAttribute('aria-label', '每日占比');
    const chart = make('div', null, 'qc-audience-chart');
    chart.setAttribute('role', 'group');
    const scale = make('div', null, 'qc-audience-scale');
    scale.setAttribute('aria-hidden', 'true');
    const groups = make('div', null, 'qc-audience-groups');
    const tooltip = make('div', null, 'qc-trend-tooltip qc-audience-tooltip');
    tooltip.setAttribute('aria-hidden', 'true');
    chart.append(scale, groups, tooltip);

    const toolbar = make('div', null, 'qc-audience-toolbar');
    const paging = make('div', null, 'qc-audience-paging');
    const search = make('input');
    search.type = 'search';
    search.value = state.query ?? '';
    search.addEventListener('input', () => {
        state.page = 0;
        state.query = search.value;
        drawPage();
    });
    const count = make('span');
    count.setAttribute('role', 'status');
    const prev = make('button', '‹');
    const next = make('button', '›');
    prev.type = next.type = 'button';
    prev.setAttribute('aria-label', '上一页');
    next.setAttribute('aria-label', '下一页');
    prev.addEventListener('click', () => { state.page--; drawPage(); });
    next.addEventListener('click', () => { state.page++; drawPage(); });
    paging.append(count, prev, next);
    toolbar.append(search, legend, paging);
    panel.append(controls, toolbar, status, chart);

    let archives, loading, data, shortDates;
    const pageSize = () => panel.clientWidth < 480 ? 4 : 8;
    let size;
    const resize = new ResizeObserver(() => {
        if (data && size !== pageSize()) drawPage();
    });
    resize.observe(panel);

    function resetFilter() {
        state.page = 0;
        state.query = search.value = '';
        paint(archives, loading);
    }

    function paint(records, pending) {
        archives = records;
        loading = pending;
        const dimension = state.dimension;
        const { dates } = qianchuanAudienceWindow(archives, selection);
        data = qianchuanAudienceTrendData(archives, { ...selection, dates, metric: metric.value, dimension });
        for (const button of options.children) button.setAttribute('aria-pressed', String(button.value === dimension));
        const name = dimensions.get(dimension);
        chart.setAttribute('aria-label', name + '近3天占比分组柱状图');
        search.placeholder = '搜索' + name;
        search.setAttribute('aria-label', search.placeholder);
        shortDates = data.days.map(day => day.date.slice(5).replace('-', '/'));
        legend.hidden = !data.days.length;
        legend.replaceChildren(...data.days.map(({ available, hasDistribution, total }, index) => {
            const entry = make('li');
            entry.toggleAttribute('data-missing', !hasDistribution);
            const swatch = make('span', null, 'qc-audience-swatch');
            colorDay(swatch, index);
            swatch.setAttribute('aria-hidden', 'true');
            const detail = available ? '\n暂无明细' : '\n未归档';
            entry.append(swatch, make('span', shortDates[index] + (hasDistribution ? '' : detail)));
            if (hasDistribution) entry.title = '当日总计 ' + valueText(total);
            return entry;
        }));
        drawPage();
    }

    function valueText(value) {
        return metric.value === qianchuanAudienceMetrics[2][0] ? currency.format(value) : percentage.format(value) + ' 次';
    }

    function drawPage() {
        size = pageSize();
        const query = search.value.trim().toLowerCase();
        const hasData = data.days.some(day => day.hasDistribution);
        const filtered = hasData ? data.groups.filter(group => group.name.toLowerCase().includes(query)) : [];
        const pages = Math.ceil(filtered.length / size);
        state.page = Math.max(0, Math.min(state.page, pages - 1));
        const start = state.page * size;
        const visible = filtered.slice(start, start + size);
        tooltip.hidden = true;
        chart.hidden = !visible.length;
        status.hidden = Boolean(visible.length);
        search.hidden = !hasData || !['province_name', 'city_name'].includes(state.dimension);
        paging.hidden = search.hidden && pages <= 1;
        prev.hidden = next.hidden = pages <= 1;
        prev.disabled = state.page === 0;
        next.disabled = state.page + 1 >= pages;
        count.textContent = pages <= 1 ? '共 ' + filtered.length + ' 项'
            : (start + 1) + '–' + (start + visible.length) + ' / ' + filtered.length;
        if (!visible.length) {
            groups.replaceChildren();
            status.textContent = hasData ? '未找到匹配地区'
                : loading ? '正在读取人群归档'
                : data.days.some(day => day.available) ? '千川暂无该指标的逐日明细'
                : state.dimension === 'user_group_label_name' ? '暂无近3天的逐日人群归档'
                : '暂无逐日分布，请选择「完整人群」重新采集';
            return;
        }
        const maxShare = Math.max(...visible.flatMap(group => group.days.map(day => day?.share ?? 0)));
        const step = maxShare > 20 ? 20 : maxShare > 5 ? 5 : maxShare > 1 ? 1 : 0.1;
        const max = Math.min(100, Math.max(1, Math.ceil(maxShare / step)) * step);
        scale.replaceChildren(...[max, max / 2, 0].map(value => {
            const line = make('span');
            line.dataset.value = percentage.format(value) + '%';
            return line;
        }));
        groups.style.setProperty('--audience-columns', visible.length);
        const focusedGroup = [...groups.children].indexOf(document.activeElement);
        groups.replaceChildren(...visible.map(group => {
            const section = make('div', null, 'qc-audience-group');
            section.tabIndex = 0;
            section.setAttribute('role', 'group');
            const change = group.changePoints == null ? null : Math.round(group.changePoints * 10) / 10;
            const signed = change == null ? '—' : (change > 0 ? '+' : '') + change.toFixed(1);
            const delta = make('span', change == null ? signed : signed + 'pp', 'qc-audience-change');
            delta.dataset.direction = change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
            const bars = make('div', null, 'qc-audience-bars');
            bars.setAttribute('aria-hidden', 'true');
            const values = group.days.map((day, index) => {
                const bar = make('span', null, 'qc-audience-bar');
                colorDay(bar, index);
                if (day?.share > 0) bar.style.height = 'max(2px, ' + (day.share / max * 100) + '%)';
                else if (day?.value === 0) bar.dataset.zero = '';
                bars.append(bar);
                if (!day) {
                    if (!data.days[index].available) return '未归档';
                    return data.days[index].hasDistribution ? '暂无该人群明细' : '暂无人群明细';
                }
                return valueText(day.value) + '  ' + shareText(day.share);
            });
            const name = make('span', group.name, 'qc-audience-group-name');
            name.title = name.textContent;
            section.append(delta, bars, name);
            group.days.forEach((day, index) => {
                const share = make('span', shareText(day?.share), 'qc-audience-share');
                colorDay(share, index);
                section.append(share);
            });
            const changeLabel = '三日占比变化 ' + (change == null ? '—' : signed + ' 个百分点');
            section.setAttribute('aria-label', [group.name, ...values.map((value, index) => shortDates[index] + ' ' + value), changeLabel].join('，'));

            function showTooltip() {
                const list = make('dl');
                values.forEach((value, index) => {
                    const label = make('dt', shortDates[index]);
                    colorDay(label, index);
                    list.append(label, make('dd', value));
                });
                const changeTerm = make('dt', '三日占比变化');
                colorDay(changeTerm, 2);
                list.append(changeTerm, make('dd', change == null ? '—' : signed + ' 个百分点'));
                tooltip.replaceChildren(make('strong', group.name), list);
                tooltip.hidden = false;
                const x = section.offsetLeft + section.clientWidth / 2;
                const w = tooltip.offsetWidth;
                const near = x + 10 + w <= chart.clientWidth ? x + 10 : x - w - 10;
                tooltip.style.left = Math.max(2, Math.min(near, chart.clientWidth - w - 2)) + 'px';
            }
            const hideTooltip = () => { tooltip.hidden = true; };
            section.addEventListener('pointerenter', showTooltip);
            section.addEventListener('pointerleave', () => { if (document.activeElement !== section) hideTooltip(); });
            section.addEventListener('focus', showTooltip);
            section.addEventListener('blur', hideTooltip);
            return section;
        }));
        groups.children[focusedGroup]?.focus({ preventScroll: true });
    }

    return { panel, paint, dispose: () => resize.disconnect() };
}
