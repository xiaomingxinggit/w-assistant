(() => {
    const get = id => document.getElementById(id);
    const grid = get('feishuGrid');
    const readout = get('feishuCell');
    const tabs = get('feishuMonths');
    const original = get('feishuOriginal');
    const linked = get('feishuLinked');
    const filter = get('feishuFilter');
    const role = get('feishuRole');
    const month = get('feishuMonth');
    const rows = get('feishuRecords').querySelector('tbody');
    const notice = get('feishuPreviewStatus');
    const excel = get('feishuOriginalMode');
    const records = get('feishuLinkedMode');
    const native = get('feishuNative');
    const zoom = get('feishuZoom');
    const clean = value => String(value ?? '').replaceAll('\u00b7', ' ').replace(/(?:_x000d_|\r)\n?/gi, '\n');
    const node = (tag, text) => {
        const element = document.createElement(tag);
        if (text !== undefined) element.textContent = clean(text);
        return element;
    };
    const widths = { hair: 1, thin: 1, medium: 2, thick: 3, double: 3 };
    const colors = ['#ffffff', '#000000', '#e7e6e6', '#44546a', '#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47'];
    let workbook, values, sheet, data, metadata, request, loadingRows;
    let version = '', linkedMode = false, nextRow = 0;

    function paint(color, fallback) {
        if (/^[a-f\d]{6}([a-f\d]{2})?$/i.test(color?.argb)) return '#' + color.argb.slice(-6);
        return colors[color?.theme] ?? fallback;
    }

    function font(style, format) {
        if (!format) return;
        if (format.name) style.fontFamily = JSON.stringify(format.name) + ', "Microsoft YaHei", sans-serif';
        if (format.size) style.fontSize = format.size + 'pt';
        if (format.bold) style.fontWeight = '700';
        if (format.italic) style.fontStyle = 'italic';
        if (format.color) style.color = paint(format.color, 'inherit');
        if (format.underline || format.strike) style.textDecoration = format.underline ? 'underline' : 'line-through';
    }

    function cellValue(cell) {
        const value = cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
        // 钉钉导出的公式可能用共享字符串作缓存，ExcelJS 会读出索引。
        if (cell.type === ExcelJS.ValueType.Formula) {
            const cached = values.Sheets[sheet.name]?.[cell.address];
            if (cached?.t === 's' || cached?.t === 'str') return cached.v;
        }
        if (value instanceof Date) {
            if (cell.numFmt === 'h:mm') return value.getUTCHours() + ':' + String(value.getUTCMinutes()).padStart(2, '0');
            return [value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate()].join('/');
        }
        if (typeof value === 'number' && cell.numFmt === 'h:mm') {
            const minutes = Math.round(value * 1440);
            return Math.floor(minutes / 60) % 24 + ':' + String(minutes % 60).padStart(2, '0');
        }
        return cell.text;
    }

    function drawCell(cell, lastRow, lastCol) {
        const el = node('div');
        el.dataset.cell = cell.address;
        const { alignment = {}, fill, border = {} } = cell;
        font(el.style, cell.font);
        const bg = fill?.pattern === 'solid' ? paint(fill.fgColor, '#fff') : '#fff';
        el.style.backgroundColor = bg;
        el.style.alignItems = ({ top: 'start', middle: 'center', bottom: 'end' })[alignment.vertical] || 'end';
        const align = alignment.horizontal || (cell.type === ExcelJS.ValueType.Number ? 'right' : 'left');
        el.style.textAlign = align;
        el.style.justifyContent = ({ right: 'end', center: 'center' })[align] || 'start';
        const edge = lastCol !== cell.col || lastRow !== cell.row ? sheet.getCell(lastRow, lastCol).border : null;
        for (const side of ['left', 'top', 'bottom', 'right']) {
            const line = (side === 'bottom' || side === 'right') && edge?.[side]?.style ? edge[side] : border[side];
            if (!line?.style) continue;
            const type = /dashed/i.test(line.style) ? 'dashed' : line.style === 'double' ? 'double' : 'solid';
            el.style.setProperty('border-' + side, (widths[line.style] || 1) + 'px ' + type + ' ' + paint(line.color, '#111'));
        }
        const content = node('span');
        content.style.transformOrigin = ({ right: 'right', center: 'center' })[align] || 'left';
        if (cell.value?.richText) {
            for (const run of cell.value.richText) {
                const part = node('span', run.text);
                font(part.style, run.font);
                content.append(part);
            }
        } else content.textContent = clean(cellValue(cell));
        el.append(content);
        if (content.textContent) el.title = content.textContent;
        return el;
    }

    function fitText(pane) {
        if (!pane?.isConnected || original.hidden) return;
        const wrap = [];
        for (const text of pane.querySelectorAll('[data-cell] > span:not(:empty)')) {
            const cell = text.parentElement;
            if (text.offsetWidth * .7 > cell.clientWidth - 4 && cell.clientHeight >= text.offsetHeight * 1.6) wrap.push(text);
        }
        for (const text of wrap) text.classList.add('fs-wrap');
        const changes = [];
        for (const text of pane.querySelectorAll('[data-cell] > span:not(:empty)')) {
            const cell = text.parentElement;
            const x = (cell.clientWidth - 4) / text.offsetWidth;
            const y = cell.clientHeight / text.offsetHeight;
            if (x < 1 || y < 1) changes.push([text, Math.min(1, x), Math.min(1, y)]);
        }
        for (const [text, x, y] of changes) {
            text.style.transform = 'scale(' + Math.max(.55, x) + ',' + Math.max(.65, y) + ')';
        }
    }

    function selectCell(cell) {
        grid.querySelector('.fs-current')?.classList.remove('fs-current');
        readout.hidden = !cell;
        readout.replaceChildren();
        if (!cell) return;
        cell.classList.add('fs-current');
        readout.append(node('strong', cell.dataset.cell), '  ', cell.textContent);
        readout.scrollTop = 0;
        grid.focus({ preventScroll: true });
    }

    function nativeLink() {
        const id = metadata?.sheetIds?.[sheet?.name];
        const url = metadata?.sheetUrl;
        native.hidden = !url;
        if (url) native.href = url + (id ? '?sheet=' + encodeURIComponent(id) : '');
        else native.removeAttribute('href');
    }

    function drawSheet(selected, focus) {
        sheet = selected;
        selectCell(null);
        nativeLink();
        if (sheet.rowCount * sheet.columnCount > 120000) {
            grid.replaceChildren(node('p', '这张工作表较大，请打开电子表格查看。'));
            return;
        }
        const pane = node('div');
        pane.className = 'fs-grid-page';
        pane.style.zoom = zoom.value;
        const view = sheet.views?.[0] || {};
        const heights = [24], cols = [38], top = [0], left = [0];
        for (let r = 1; r <= sheet.rowCount; r++) {
            const row = sheet.getRow(r);
            top.push(top[r - 1] + heights[r - 1]);
            heights.push(row.hidden ? 0 : Math.round((row.height || sheet.properties.defaultRowHeight || 15) * 4 / 3));
        }
        for (let c = 1; c <= sheet.columnCount; c++) {
            const col = sheet.getColumn(c);
            left.push(left[c - 1] + cols[c - 1]);
            cols.push(col.hidden ? 0 : Math.round((col.width || sheet.properties.defaultColWidth || 9) * 7.5));
        }
        pane.style.gridTemplateColumns = cols.join('px ') + 'px';
        pane.style.gridTemplateRows = heights.join('px ') + 'px';
        const merges = new Map(sheet.model.merges.map(range => {
            const [first, last] = range.split(':');
            return [first, sheet.getCell(last)];
        }));
        let target;
        for (let r = 0; r < heights.length; r++) {
            if (!heights[r]) continue;
            for (let c = 0; c < cols.length; c++) {
                if (!cols[c]) continue;
                const cell = r && c ? sheet.getCell(r, c) : null;
                if (cell?.isMerged && cell.master !== cell) continue;
                const end = merges.get(cell?.address);
                const el = cell ? drawCell(cell, end?.row || r, end?.col || c) :
                    node('div', r || (c ? sheet.getColumn(c).letter : ''));
                if (!cell) el.className = 'fs-grid-label';
                el.style.gridArea = [r + 1, c + 1, (end?.row || r) + 2, (end?.col || c) + 2].join('/');
                const frozenRow = r <= (view.ySplit || 0), frozenColumn = c <= (view.xSplit || 0);
                if (frozenRow || frozenColumn) {
                    el.style.position = 'sticky';
                    if (frozenRow) el.style.top = top[r] + 'px';
                    if (frozenColumn) el.style.left = left[c] + 'px';
                    el.style.zIndex = String(1 + Number(frozenRow) + Number(frozenColumn));
                }
                if (cell && cell.address === focus) target = el;
                pane.append(el);
            }
        }
        grid.replaceChildren(pane);
        grid.scrollTo(0, 0);
        fitText(pane);
        for (const [i, button] of Array.from(tabs.children).entries()) {
            const active = workbook.worksheets[i] === sheet;
            button.setAttribute('aria-pressed', String(active));
            if (active) tabs.scrollLeft = button.offsetLeft - tabs.offsetLeft - 8;
        }
        if (target) {
            selectCell(target);
            target.scrollIntoView({ block: 'center', inline: 'center' });
        }
    }

    function showMessage(text) {
        notice.textContent = text;
        notice.hidden = !text;
    }

    function drawRows() {
        nextRow = 0;
        rows.replaceChildren();
        get('feishuRecords').scrollTop = 0;
        appendRows();
    }

    function appendRows() {
        if (!data) return;
        const text = filter.value.trim().toLowerCase();
        const fragment = document.createDocumentFragment();
        while (nextRow < data.length && fragment.childElementCount < 500) {
            const item = data[nextRow++];
            if ((role.value && item.岗位 !== role.value) || (month.value && item.工作表 !== month.value)) continue;
            const date = new Date(item.日期 + 28800000).toISOString().slice(0, 10);
            const values = [date, item.店铺, item.岗位, item.人员, item.时段, item.工时];
            if (text && !clean(values.join(' ')).toLowerCase().includes(text)) continue;
            const tr = node('tr');
            for (const value of values) tr.append(node('td', value));
            const td = node('td');
            const button = node('button', item.工作表 + ' ' + item.单元格);
            button.type = 'button';
            button.addEventListener('click', () => {
                mode(false);
                drawSheet(workbook.getWorksheet(item.工作表), item.单元格);
            });
            td.append(button);
            tr.append(td);
            fragment.append(tr);
        }
        if (!fragment.childElementCount && !rows.childElementCount) {
            const empty = node('td', '没有匹配的班次');
            empty.colSpan = 7;
            const tr = node('tr');
            tr.append(empty);
            fragment.append(tr);
        }
        rows.append(fragment);
    }

    async function loadRows() {
        if (data || loadingRows || !workbook) return;
        const signal = request.signal;
        loadingRows = true;
        try {
            showMessage('正在读取班次…');
            const response = await fetch('/api/feishu/sync/records', { signal, cache: 'no-store' });
            if (!response.ok) throw new Error();
            const result = await response.json();
            signal.throwIfAborted();
            data = result;
            drawRows();
            showMessage('');
        } catch {
            if (!signal.aborted && linkedMode) showMessage('无法读取班次，请重新打开关联多维表格。');
        } finally {
            if (!signal.aborted) loadingRows = false;
        }
    }

    function mode(showLinked) {
        linkedMode = showLinked;
        excel.setAttribute('aria-pressed', String(!showLinked));
        records.setAttribute('aria-pressed', String(showLinked));
        original.hidden = !workbook || showLinked;
        linked.hidden = !workbook || !showLinked;
        if (!workbook) return;
        showMessage('');
        if (showLinked) void loadRows();
        else fitText(grid.firstChild);
    }

    async function preview(last, loadScript) {
        if (!loadScript || version === last?.syncedAt) return;
        request?.abort();
        request = new AbortController();
        const { signal } = request;
        version = last?.syncedAt;
        const selected = sheet?.name;
        workbook = values = sheet = data = null;
        loadingRows = false;
        metadata = last;
        nativeLink();
        mode(linkedMode);
        if (!last) return showMessage('同步后可预览原版排班表。');
        showMessage('正在读取原件…');
        try {
            const [response] = await Promise.all([
                fetch('/api/feishu/sync/workbook', { cache: 'no-store', signal }), loadScript('exceljs.js'), loadScript('xlsx.js')
            ]);
            if (!response.ok || response.status === 204) throw new Error();
            const book = new ExcelJS.Workbook();
            const bytes = await response.arrayBuffer();
            await book.xlsx.load(bytes);
            signal.throwIfAborted();
            values = XLSX.read(bytes, { type: 'array', cellText: false, cellHTML: false, cellFormula: false });
            workbook = book;
            tabs.replaceChildren();
            month.replaceChildren(new Option('全部工作表', ''));
            for (const item of book.worksheets) {
                const button = node('button', item.name);
                button.type = 'button';
                button.addEventListener('click', () => {
                    month.value = item.name;
                    drawSheet(item);
                    drawRows();
                });
                tabs.append(button);
                month.add(new Option(clean(item.name), item.name));
            }
            drawSheet(book.getWorksheet(selected) || book.worksheets[0]);
            month.value = sheet.name;
            mode(linkedMode);
        } catch {
            if (signal.aborted) return;
            version = '';
            showMessage('无法打开排班原件，请重新同步。');
        }
    }

    zoom.addEventListener('change', () => { if (grid.firstChild) grid.firstChild.style.zoom = zoom.value; });
    grid.addEventListener('click', event => selectCell(event.target.closest('[data-cell]')));
    grid.addEventListener('keydown', event => { if (event.key === 'Escape') selectCell(null); });
    get('feishuRecords').addEventListener('scroll', ({ target }) => {
        if (nextRow < data?.length && target.scrollTop + target.clientHeight >= target.scrollHeight - 320) appendRows();
    });
    excel.addEventListener('click', () => mode(false));
    records.addEventListener('click', () => mode(true));
    filter.addEventListener('input', drawRows);
    for (const select of [role, month]) select.addEventListener('change', drawRows);
    window.previewFeishuRoster = preview;
})();
