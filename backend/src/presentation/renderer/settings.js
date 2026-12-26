(() => {
    const byId = (id) => document.getElementById(id);
    const dialog = byId('settingsDialog');
    const trigger = byId('openSettings');
    const browserReturn = byId('browserReturn');
    const form = byId('feishuSettingsForm');
    const feishuCategory = byId('feishuCategory');
    const browserCategory = byId('playwrightCategory');
    const browserForm = byId('playwrightSettingsForm');
    const fieldset = byId('feishuSettingsFields');
    const appId = byId('feishuAppId');
    const secret = byId('feishuAppSecret');
    const clearButton = byId('feishuClearSecret');
    const saveButton = byId('saveFeishuSettings');
    const retryButton = byId('retryFeishuSettings');
    const status = byId('feishuSettingsStatus');
    const addButton = byId('addFeishuResource');
    const list = byId('feishuResourceList');
    const template = byId('feishuResourceTemplate');
    const setupEnabled = byId('feishuTab')?.dataset.enabled === 'true';
    const initialize = byId('feishuInitialize');
    const setupReview = byId('feishuSetupReview');
    const confirmSetup = byId('feishuConfirmSetup');
    const cancelSetup = byId('feishuCancelSetup');
    const connect = setupEnabled ? window.createFeishuConnect({
        byId, requestJson, requestError, updateControls, load, showManual, setStatus
    }) : null;
    const resourceKeys = ['documentUrl', 'appToken', 'tableId'];
    const rows = [];
    const pendingTests = new Set();
    let runningTests = 0;
    let saved = null;
    let loadController = null;
    let saving = false;
    let reopenedDuringSave = false;
    let conflict = false;
    let clearSecret = false;
    let setupTicket = null;
    let setupController = null;
    let returnFocus;
    let viewingLink = false;

    function parseResource(value) {
        if (!/^https:\/\/[^/@?#\\]+(?:[/?#]|$)/i.test(value) || value.includes('\\')) return null;
        let url;
        try {
            url = new URL(value);
        } catch {
            return null;
        }
        const host = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+feishu\.cn$/;
        if (url.protocol !== 'https:' || url.username || url.password || url.port || !host.test(url.hostname)) return null;
        const match = /^\/(base|wiki|docx|docs|sheets)\/([\w-]+)\/?$/i.exec(url.pathname);
        if (!match) return null;
        const [, category, token] = match;
        const kind = category.toLowerCase();
        const table = url.searchParams.get('table') || '';
        return {
            kind,
            resource: `${url.hostname}/${kind}/${token}`,
            appToken: kind === 'base' ? token : '',
            tableId: (kind === 'base' || kind === 'wiki') && /^[\w-]+$/.test(table) ? table : ''
        };
    }

    function setStatus(message = '', state = '') {
        status.textContent = message.replaceAll('\u00b7', ' ');
        status.dataset.state = state;
    }

    function hasSecret() {
        return !clearSecret && Boolean(secret.value ? secret.value.trim() : saved?.hasAppSecret);
    }

    function resourceValues(row) {
        return { id: row.id, ...Object.fromEntries(resourceKeys.map(key => [key, row[key].value.trim()])) };
    }

    function currentResources() {
        return rows.map(resourceValues).filter(row => resourceKeys.some(key => row[key]));
    }

    function sameResources(a, b) {
        return a.length === b.length && a.every((row, i) =>
            row.id === b[i].id && resourceKeys.every(key => row[key] === b[i][key]));
    }

    function connectionReady(row) {
        if (!dialog.open || form.hidden || fieldset.hidden || !saved || !appId.value.trim() || !hasSecret()) return false;
        const url = row.documentUrl.value.trim();
        return url ? ['base', 'wiki'].includes(parseResource(url)?.kind) : Boolean(row.appToken.value.trim());
    }

    function cancelTest(row) {
        clearTimeout(row.timer);
        pendingTests.delete(row);
        row.controller?.abort();
        row.controller = null;
        row.status.textContent = '';
        row.status.dataset.state = '';
    }

    function scheduleTest(row) {
        cancelTest(row);
        if (connectionReady(row)) row.timer = setTimeout(() => queueTest(row), 800);
    }

    function queueTest(row) {
        clearTimeout(row.timer);
        if (row.controller || !connectionReady(row)) return;
        pendingTests.add(row);
        row.test.disabled = true;
        row.status.textContent = '等待读取…';
        drainTests();
    }

    function drainTests() {
        while (runningTests < 2 && pendingTests.size) {
            const row = pendingTests.values().next().value;
            pendingTests.delete(row);
            runningTests++;
            void testConnection(row).finally(() => {
                runningTests--;
                drainTests();
            });
        }
    }

    async function testConnection(row) {
        const controller = new AbortController();
        row.controller = controller;
        row.status.textContent = '正在读取飞书表格…';
        row.status.dataset.state = '';
        try {
            const { documentUrl, appToken, tableId } = resourceValues(row);
            const payload = { appId: appId.value.trim(), documentUrl, appToken, tableId };
            if (secret.value) payload.appSecret = secret.value;
            const data = await requestJson('/api/settings/feishu/test', 'POST', payload, 30000, controller.signal);
            if (controller.signal.aborted) return;
            if (typeof data?.ok !== 'boolean' || typeof data.message !== 'string' || !data.message) throw new Error('连接测试返回的数据无效。');
            row.status.textContent = data.message.replaceAll('\u00b7', ' ');
            row.status.dataset.state = data.ok ? 'success' : 'error';
        } catch (error) {
            if (controller.signal.aborted) return;
            row.status.textContent = requestError(error).replaceAll('\u00b7', ' ');
            row.status.dataset.state = 'error';
        } finally {
            if (row.controller === controller) {
                row.controller = null;
                row.test.disabled = !connectionReady(row);
            }
        }
    }

    function patchValues() {
        const patch = {};
        if (appId.value.trim() !== saved.appId) patch.appId = appId.value.trim();
        const resources = currentResources();
        if (!sameResources(resources, saved.resources)) {
            patch.resources = resources;
            patch.expectedResources = saved.resources;
        }
        if (clearSecret) patch.appSecret = '';
        else if (secret.value) patch.appSecret = secret.value;
        return patch;
    }

    function resetSetup() {
        setupTicket = null;
        setupReview.hidden = true;
        initialize.setAttribute('aria-expanded', 'false');
        byId('feishuSetupOwner').textContent = byId('feishuSetupApp').textContent = '';
    }

    function showManual(open) {
        fieldset.hidden = !open;
        if (!open) {
            resetSetup();
            if (!conflict) setStatus();
        }
        rows.forEach(open ? scheduleTest : cancelTest);
        updateControls();
    }

    function updateControls() {
        const busy = Boolean(loadController || saving || setupController || connect?.active);
        fieldset.disabled = busy || !saved;
        fieldset.setAttribute('aria-busy', String(busy));
        const dirty = saved && Object.keys(patchValues()).length > 0;
        saveButton.hidden = fieldset.hidden;
        saveButton.disabled = fieldset.disabled || conflict || !dirty;
        if (setupEnabled) {
            if (dirty || !saved || conflict) resetSetup();
            const bound = Boolean(saved?.bound && !dirty);
            byId('feishuSetup').hidden = bound || Boolean(saved?.pendingConnection);
            initialize.hidden = Boolean(setupTicket);
            initialize.disabled = fieldset.disabled || conflict || dirty || bound || saved?.syncUnavailable ||
                !saved?.appId || !saved.hasAppSecret;
            initialize.title = initialize.disabled ? '先保存应用凭证' : '';
            connect.render(saved, { busy, dirty, conflict, reviewing: Boolean(setupTicket) });
        }
        saveButton.textContent = saving ? '保存中…' : '保存';
        clearButton.hidden = !saved?.hasAppSecret;
        clearButton.textContent = clearSecret ? '撤销清除' : '清除';
        clearButton.setAttribute('aria-label', `${clearButton.textContent} App Secret`);
        clearButton.dataset.pending = String(clearSecret);
        secret.placeholder = clearSecret ? '保存后清除 App Secret' : saved?.hasAppSecret ? '已配置，留空保留' : '输入 App Secret';
        rows.forEach((row, i) => {
            const name = rows.length === 1 ? '资源链接' : `资源链接 ${i + 1}`;
            row.label.textContent = name;
            row.remove.setAttribute('aria-label', `移除${name}`);
            row.remove.hidden = rows.length === 1 && resourceKeys.every(key => !row[key].value);
            row.test.disabled = !connectionReady(row) || Boolean(row.controller) || pendingTests.has(row);
        });
    }

    function updateHelp(row, validate = false) {
        const value = row.documentUrl.value.trim();
        const parsed = parseResource(value);
        const invalid = Boolean(validate && value && !parsed);
        if (invalid) row.documentUrl.setAttribute('aria-invalid', 'true');
        else row.documentUrl.removeAttribute('aria-invalid');
        row.help.textContent = invalid ? '请输入有效的飞书文档或多维表格链接。' :
            parsed && !['base', 'wiki'].includes(parsed.kind) ? '测试连接需要多维表格链接。' : '';
        row.help.hidden = !row.help.textContent;
        row.help.dataset.state = invalid ? 'error' : '';
        return !invalid;
    }

    function addRow(resource = { id: crypto.randomUUID() }) {
        const element = template.content.firstElementChild.cloneNode(true);
        const find = selector => element.querySelector(selector);
        const row = {
            id: resource.id, element, label: find('[data-resource-label]'), help: find('[data-document-help]'),
            remove: find('[data-remove-resource]'), test: find('[data-test-resource]'), status: find('[data-connection-status]')
        };
        for (const key of resourceKeys) {
            row[key] = find(`[name="${key}"]`);
            row[key].value = resource[key] || '';
        }
        element.dataset.resourceId = row.id;
        row.documentUrl.id = `feishu-url-${row.id}`;
        row.label.htmlFor = row.documentUrl.id;
        row.label.id = `feishu-label-${row.id}`;
        element.setAttribute('aria-labelledby', row.label.id);
        row.help.id = `feishu-help-${row.id}`;
        row.documentUrl.setAttribute('aria-describedby', row.help.id);
        row.status.id = `feishu-status-${row.id}`;
        row.test.setAttribute('aria-describedby', row.status.id);
        let previousLink = parseResource(row.documentUrl.value);
        element.addEventListener('input', event => {
            if (event.target === row.documentUrl) {
                const link = parseResource(row.documentUrl.value.trim());
                const changed = previousLink && previousLink.resource !== link?.resource;
                for (const key of ['appToken', 'tableId']) {
                    if (link?.[key]) row[key].value = link[key];
                    else if (changed || (previousLink?.[key] && row[key].value === previousLink[key])) row[key].value = '';
                }
                previousLink = link;
            }
            updateHelp(row);
            if (!conflict) setStatus();
            scheduleTest(row);
            updateControls();
        });
        row.documentUrl.addEventListener('change', () => updateHelp(row, true));
        row.test.addEventListener('click', () => queueTest(row));
        row.remove.addEventListener('click', () => {
            cancelTest(row);
            const index = rows.indexOf(row);
            rows.splice(index, 1);
            element.remove();
            if (!rows.length) addRow();
            if (!conflict) setStatus();
            updateControls();
            rows[Math.min(index, rows.length - 1)].documentUrl.focus();
        });
        updateHelp(row);
        rows.push(row);
        list.append(element);
        return row;
    }

    function replaceRows(resources) {
        rows.forEach(cancelTest);
        rows.length = 0;
        list.replaceChildren();
        resources.forEach(addRow);
        if (!resources.length) addRow();
    }

    async function requestJson(path, method, patch, timeoutMs, signal) {
        const timeout = AbortSignal.timeout(timeoutMs);
        const options = { method, cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
        if (patch) {
            options.headers = { 'Content-Type': 'application/json' };
            options.body = JSON.stringify(patch);
            if (patch.action === 'cancel') options.keepalive = true;
        }
        const response = await fetch(path, options);
        const data = await response.json().catch(() => {
            if (options.signal.aborted) throw options.signal.reason;
            return null;
        });
        if (!response.ok) {
            const error = new Error(data?.error || `设置请求失败（HTTP ${response.status}）。`);
            error.status = response.status;
            throw error;
        }
        return data;
    }

    async function requestSettings(method, patch, signal) {
        const data = await requestJson('/api/settings/feishu', method, patch, method === 'PATCH' ? 20000 : 10000, signal);
        if (typeof data?.hasAppSecret !== 'boolean' || typeof data.appId !== 'string' || !Array.isArray(data.resources)
            || !data.resources.every(row => row && typeof row.id === 'string' && resourceKeys.every(key => typeof row[key] === 'string'))) {
            throw new Error('设置服务返回的数据无效。');
        }
        if (setupEnabled) {
            const state = await requestJson('/api/feishu/sync', 'GET', null, 10000, signal).catch(() => null);
            data.bound = parseResource(state?.url)?.kind === 'base' ? state.url : '';
            data.folderUrl = state?.folderUrl;
            data.syncRevision = typeof state?.bindingRevision === 'string' ? state.bindingRevision : '';
            data.canDisconnect = state?.canDisconnect === true;
            data.canRestore = state?.canRestore === true;
            data.pendingConnection = state?.pendingConnection === true;
            data.syncUnavailable = typeof state?.url !== 'string' || Boolean(state.url && !data.bound);
        }
        return data;
    }

    async function setupSync(ticket) {
        if (setupController || !dialog.open || form.hidden || fieldset.disabled || conflict ||
            Object.keys(patchValues()).length || (ticket ? ticket !== setupTicket : initialize.disabled)) return;
        const controller = setupController = new AbortController();
        updateControls();
        setStatus(ticket ? '正在绑定同步文件夹…' : '正在核对应用所有者…');
        try {
            const result = await requestJson('/api/feishu/sync/setup', 'POST', ticket ? { ticket } : {},
                ticket ? 180000 : 60000, controller.signal);
            if (controller.signal.aborted) return;
            if (result?.configured) {
                showManual(false);
                await load();
                if (saved?.bound && !controller.signal.aborted) setStatus('排班表已绑定。', 'success');
                return;
            }
            if (!result?.ticket || !result.ownerId || !result.appName) throw new Error('无法核对应用所有者。');
            setupTicket = result.ticket;
            byId('feishuSetupApp').textContent = result.appName.replaceAll('\u00b7', ' ');
            byId('feishuSetupOwner').textContent = [result.ownerName, result.ownerId].filter(Boolean).join(' ').replaceAll('\u00b7', ' ');
            const summary = connect.setupSummary(result);
            byId('feishuSetupSummary').textContent = summary.text;
            confirmSetup.textContent = summary.action;
            setupReview.hidden = false;
            initialize.setAttribute('aria-expanded', 'true');
            setStatus();
        } catch (error) {
            if (controller.signal.aborted) return;
            resetSetup();
            setStatus(requestError(error), 'error');
        } finally {
            if (setupController === controller) {
                setupController = null;
                updateControls();
                if (setupTicket) cancelSetup.focus();
            }
        }
    }

    initialize.addEventListener('click', () => setupSync(null));
    confirmSetup.addEventListener('click', () => { if (setupTicket) void setupSync(setupTicket); });
    cancelSetup.addEventListener('click', () => {
        resetSetup();
        updateControls();
        initialize.focus();
    });

    function requestError(error) {
        if (error.name === 'TimeoutError') return '请求超时，请重试。';
        if (error instanceof TypeError) return '无法连接设置服务，请重试。';
        return error.message;
    }

    async function load() {
        loadController?.abort();
        const controller = new AbortController();
        loadController = controller;
        saved = null;
        conflict = false;
        clearSecret = false;
        appId.value = secret.value = '';
        replaceRows([]);
        retryButton.hidden = true;
        updateControls();
        setStatus('正在读取设置…');
        try {
            const data = await requestSettings('GET', null, controller.signal);
            if (controller.signal.aborted) return;
            saved = data;
            appId.value = data.appId;
            replaceRows(data.resources);
            rows.forEach(scheduleTest);
            setStatus();
            return true;
        } catch (error) {
            if (controller.signal.aborted) return;
            setStatus(requestError(error), 'error');
            retryButton.textContent = '重试';
            retryButton.hidden = false;
        } finally {
            if (loadController === controller) {
                loadController = null;
                updateControls();
            }
        }
    }

    function setupBrowserSettings() {
        const endpoint = '/api/settings/playwright';
        const fields = byId('playwrightFields');
        const token = byId('playwrightToken');
        const clear = byId('playwrightClearToken');
        const save = byId('savePlaywright');
        const test = byId('testPlaywright');
        const retry = byId('retryPlaywright');
        const pairing = byId('playwrightPairing');
        const feedback = byId('playwrightStatus');
        let settings;
        let busy = false;
        let clearing = false;

        function message(text = '', state = '') {
            feedback.textContent = text.replace(/\u00b7/g, ' ');
            feedback.dataset.state = state;
        }

        function render() {
            const changed = Boolean(token.value) || clearing;
            fields.disabled = busy || !settings;
            save.disabled = fields.disabled || !changed;
            test.disabled = fields.disabled || changed;
            retry.hidden = busy || !!settings;
            clear.hidden = !settings?.hasToken;
            clear.textContent = clearing ? '撤销清除' : '清除';
            clear.dataset.pending = String(clearing);
            clear.setAttribute('aria-label', clear.textContent + ' Token');
            token.placeholder = clearing ? '保存后清除 Token' : settings?.hasToken ? '留空保留，粘贴新值替换' : '可选，留空手动确认';
            pairing.textContent = !settings ? '' : settings.hasToken ? '已配置' : '手动确认';
            pairing.dataset.state = settings?.hasToken ? 'success' : '';
        }

        function resetDraft() {
            token.value = '';
            clearing = false;
            if (!busy) message();
            render();
        }

        async function run(method) {
            if (busy || browserForm.hidden) return;
            busy = true;
            const testing = method === 'POST';
            const saving = method === 'PATCH';
            const patch = {};
            if (saving && token.value) patch.token = token.value;
            else if (saving && clearing) patch.clearToken = true;
            if (method === 'GET') settings = null;
            token.value = '';
            if (testing) message(settings?.hasToken ? '正在连接 Chrome…' : '请在 Chrome 扩展页确认连接。');
            else message(saving ? '正在保存…' : '正在读取设置…');
            render();
            try {
                const data = await requestJson(testing ? endpoint + '/test' : endpoint, method,
                    testing ? {} : saving ? patch : null, testing ? 120000 : 20000);
                if (testing) {
                    if (data?.ok !== true) throw new Error('无法连接 Chrome，请检查扩展和配置。');
                    message('连接成功。', 'success');
                } else {
                    if (typeof data?.hasToken !== 'boolean') throw new Error('连接设置无效。');
                    settings = { hasToken: data.hasToken };
                    resetDraft();
                    if (saving) message('已保存。', 'success');
                    else message();
                }
            } catch (error) {
                if (error.status === 404) message('本机服务未启用自动采集。', 'error');
                else if (patch.token) message('保存失败，请检查 Token。', 'error');
                else message(requestError(error), 'error');
            } finally {
                busy = false;
                render();
            }
        }

        function edited() {
            if (token.value) clearing = false;
            message();
            render();
        }

        token.addEventListener('input', edited);
        clear.addEventListener('click', () => {
            token.value = '';
            clearing = !clearing;
            edited();
            if (clearing) message('保存后将改为手动确认。');
        });
        browserForm.addEventListener('submit', event => {
            event.preventDefault();
            if (!save.disabled) void run('PATCH');
        });
        test.addEventListener('click', () => { if (!test.disabled) void run('POST'); });
        retry.addEventListener('click', () => void run('GET'));
        return { resetDraft, load: () => run('GET') };
    }

    const browserSettings = setupBrowserSettings();
    browserCategory.hidden = Boolean(window.electronAPI?.browser);

    function showCategory(browser, first = false) {
        if (browser && browserCategory.hidden) return;
        if (!first && browser === form.hidden) return;
        form.hidden = browser;
        browserForm.hidden = !browser;
        (browser ? feishuCategory : browserCategory).removeAttribute('aria-current');
        (browser ? browserCategory : feishuCategory).setAttribute('aria-current', 'page');
        browserSettings.resetDraft();
        if (browser) {
            if (connect?.close()) saved = null;
            secret.value = '';
            rows.forEach(cancelTest);
            if (first) saved = null;
            void browserSettings.load();
        } else if (saving) {
            reopenedDuringSave = true;
        } else if (first || !saved) {
            fieldset.hidden = setupEnabled;
            void load();
        } else {
            rows.forEach(scheduleTest);
            updateControls();
        }
    }

    function open() {
        if (dialog.open) return;
        if (viewingLink) {
            viewingLink = false;
            browserReturn.hidden = true;
            dialog.showModal();
            return;
        }
        const active = document.activeElement;
        returnFocus = active instanceof HTMLElement && active !== document.body ? active : trigger;
        dialog.showModal();
        showCategory(false, true);
    }

    trigger.addEventListener('click', open);
    if (window.electronAPI?.browser) {
        browserReturn.addEventListener('click', open);
        dialog.addEventListener('click', event => {
            if (event.defaultPrevented || !event.target.closest('a[href^="https://"][target="_blank"]')) return;
            viewingLink = true;
            browserReturn.hidden = false;
            dialog.close();
        });
    }
    feishuCategory.addEventListener('click', () => showCategory(false));
    browserCategory.addEventListener('click', () => showCategory(true));
    byId('closeSettings').addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape') event.stopPropagation();
    });
    dialog.addEventListener('close', () => {
        if (dialog.open || viewingLink) return;
        connect?.close();
        setupController?.abort();
        setupController = null;
        resetSetup();
        loadController?.abort();
        rows.forEach(cancelTest);
        secret.value = '';
        browserSettings.resetDraft();
        (returnFocus?.isConnected ? returnFocus : trigger).focus({ preventScroll: true });
    });
    retryButton.addEventListener('click', load);
    addButton.addEventListener('click', () => {
        const row = addRow();
        if (!conflict) setStatus();
        updateControls();
        row.documentUrl.focus();
    });

    document.addEventListener('keydown', event => {
        const modifier = window.electronAPI?.platform === 'darwin' ? event.metaKey : event.ctrlKey;
        if (event.key !== ',' || !modifier || event.altKey || event.shiftKey) return;
        event.preventDefault();
        open();
    });

    function credentialsChanged() {
        if (!conflict) setStatus();
        rows.forEach(scheduleTest);
        updateControls();
    }
    appId.addEventListener('input', credentialsChanged);
    secret.addEventListener('input', () => {
        if (secret.value) clearSecret = false;
        credentialsChanged();
    });
    clearButton.addEventListener('click', () => {
        clearSecret = !clearSecret;
        secret.value = '';
        credentialsChanged();
        if (clearSecret && !conflict) setStatus('保存后清除 App Secret。');
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (fieldset.disabled || conflict) return;
        const invalid = rows.find(row => !updateHelp(row, true));
        if (invalid) {
            invalid.documentUrl.focus();
            return;
        }
        const patch = patchValues();
        if (!Object.keys(patch).length) return;
        if (typeof saved.bindingRevision === 'string') patch.expectedRevision = saved.bindingRevision;
        saving = true;
        reopenedDuringSave = false;
        updateControls();
        setStatus('正在保存设置…');
        try {
            const data = await requestSettings('PATCH', patch);
            const credentialsChanged = data.appId !== appId.value.trim() || data.hasAppSecret !== hasSecret();
            const linksChanged = !sameResources(data.resources, currentResources());
            saved = data;
            clearSecret = false;
            secret.value = '';
            appId.value = data.appId;
            if (linksChanged) replaceRows(data.resources);
            if (linksChanged || credentialsChanged || reopenedDuringSave) rows.forEach(scheduleTest);
            setStatus('飞书设置已保存。', 'success');
        } catch (error) {
            if (error.status === 409) {
                conflict = true;
                retryButton.hidden = false;
                retryButton.textContent = '重新加载';
                setStatus('其他窗口已更新飞书设置。重新加载会放弃当前未保存的修改。', 'error');
            } else {
                setStatus(requestError(error), 'error');
            }
        } finally {
            saving = false;
            updateControls();
        }
    });
})();
