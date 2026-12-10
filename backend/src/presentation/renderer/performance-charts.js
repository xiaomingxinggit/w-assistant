(() => {
    const { echarts } = window;
    if (!echarts) return;

    const chartSelector = '#chart-main, .duration-echart';
    const refreshTheme = new WeakMap();
    const root = document.documentElement;
    const init = echarts.init;

    function readPalette() {
        const style = getComputedStyle(root);
        const token = (name) => style.getPropertyValue(name).trim();
        const blue = token('--accent-blue');
        const green = token('--ratio-color');
        return {
            text: token('--text-main'),
            muted: token('--text-muted'),
            line: token('--border-color'),
            surface: token('--glass-subcard-bg'),
            font: token('--font-body'),
            seriesColors: {
                '主播工时': blue,
                '中控工时': green,
                '排班表计划': blue,
                '千川自动生成': green,
                '人工统计': token('--gpm-color')
            }
        };
    }

    function styledAxis(axis, palette, themeOnly) {
        return {
            ...(themeOnly ? {} : axis),
            axisLabel: { ...axis.axisLabel, color: palette.muted },
            nameTextStyle: { ...axis.nameTextStyle, color: palette.muted },
            axisLine: { ...axis.axisLine, lineStyle: { ...axis.axisLine?.lineStyle, color: palette.line } },
            splitLine: { ...axis.splitLine, lineStyle: { ...axis.splitLine?.lineStyle, color: palette.line } }
        };
    }

    function themedOptions(option, palette, comparison, themeOnly = false) {
        const result = {
            ...(themeOnly ? {} : option),
            textStyle: { ...option.textStyle, color: palette.text, fontFamily: palette.font },
            xAxis: styledAxis(option.xAxis, palette, themeOnly),
            yAxis: styledAxis(option.yAxis, palette, themeOnly),
            series: option.series.map((series) => ({
                ...(themeOnly ? { name: series.name } : series),
                itemStyle: { ...series.itemStyle, color: palette.seriesColors[series.name] ?? series.itemStyle?.color },
                ...(series.label && { label: { ...series.label, color: palette.text } })
            }))
        };
        if (option.legend) {
            result.legend = {
                ...option.legend,
                textStyle: { ...option.legend.textStyle, color: palette.muted }
            };
        }
        if (option.tooltip) {
            // The compare formatter uses light inline colors on its dark tooltip.
            result.tooltip = comparison ? {
                ...option.tooltip,
                textStyle: { ...option.tooltip.textStyle, fontFamily: palette.font }
            } : {
                ...option.tooltip,
                backgroundColor: palette.surface,
                borderColor: palette.line,
                textStyle: { ...option.tooltip.textStyle, color: palette.text, fontFamily: palette.font }
            };
        }
        if (!themeOnly && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            result.animation = false;
        }
        return result;
    }

    echarts.init = function (node, ...args) {
        const chart = init.call(this, node, ...args);
        if (!node.matches(chartSelector) || refreshTheme.has(chart)) return chart;

        const comparison = node.id === 'chart-main';
        const setOption = chart.setOption.bind(chart);
        let lastOption;
        chart.setOption = (option, ...settings) => {
            lastOption = option;
            return setOption(themedOptions(option, readPalette(), comparison), ...settings);
        };
        refreshTheme.set(chart, (palette) => {
            if (lastOption) setOption(themedOptions(lastOption, palette, comparison, true), { silent: true });
        });
        return chart;
    };

    new MutationObserver(() => {
        const palette = readPalette();
        for (const node of document.querySelectorAll(chartSelector)) {
            refreshTheme.get(echarts.getInstanceByDom(node))?.(palette);
        }
    }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
})();
