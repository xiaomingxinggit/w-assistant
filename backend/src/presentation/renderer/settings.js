(() => {
    const byId = (id) => document.getElementById(id);
    const dialog = byId('settingsDialog');
    const trigger = byId('openSettings');
    const form = byId('feishuSettingsForm');
    const fieldset = byId('feishuSettingsFields');
    const secret = byId('feishuAppSecret');
    const clearButton = byId('feishuClearSecret');
    const documentHelp = byId('feishuDocumentHelp');
    const advanced = byId('feishuAdvanced');
    const saveButton = byId('saveFeishuSettings');
    const retryButton = byId('retryFeishuSettings');
    const status = byId('feishuSettingsStatus');
    const fields = {
        appId: byId('feishuAppId'),
        documentUrl: byId('feishuDocumentUrl'),
        appToken: byId('feishuAppToken'),
        tableId: byId('feishuTableId')
    };
    const resourceFields = ['appToken', 'tableId'];
    let saved = null;
    let loadController = null;
    let saving = false;
    let clearSecret = false;
    let linkValues = {};
    let returnFocus;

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
            appToken: kind === 'base' ? token : '',
            tableId: (kind === 'base' || kind === 'wiki') && /^[\w-]+$/.test(table) ? table : ''
        };
    }

    function updateResourceHelp(link, validate = false) {
        const invalid = validate && fields.documentUrl.value.trim() && !link;
        if (invalid) fields.documentUrl.setAttribute('aria-invalid', 'true');
        else fields.documentUrl.removeAttribute('aria-invalid');
        documentHelp.textContent = invalid ? '请输入有效的飞书文档或多维表格链接。' :
            link?.kind === 'wiki' && !fields.appToken.value.trim() ? 'Wiki 中的多维表格需在高级设置中填写 App Token。' : '';
        documentHelp.dataset.state = invalid ? 'error' : '';
        documentHelp.hidden = !documentHelp.textContent;
        return !invalid;
    }

    function setStatus(message = '', state = '') {
        status.textContent = message;
        status.dataset.state = state;
    }

    function patchValues() {
        const patch = {};
        for (const [key, input] of Object.entries(fields)) {
            const value = input.value.trim();
            if (value !== saved[key]) patch[key] = value;
        }
        if (clearSecret) patch.appSecret = '';
        else if (secret.value) patch.appSecret = secret.value;
        return patch;
    }

    function updateControls() {
        const busy = Boolean(loadController || saving);
        fieldset.disabled = busy || !saved;
        fieldset.setAttribute('aria-busy', String(busy));
        saveButton.disabled = fieldset.disabled || !Object.keys(patchValues()).length;
        saveButton.textContent = saving ? '保存中…' : '保存';
        clearButton.hidden = !saved?.hasAppSecret;
        clearButton.textContent = clearSecret ? '撤销清除' : '清除';
        clearButton.setAttribute('aria-label', `${clearButton.textContent} App Secret`);
        clearButton.dataset.pending = String(clearSecret);
        secret.placeholder = clearSecret ? '保存后清除 App Secret' : saved?.hasAppSecret ? '已配置，留空保留' : '输入 App Secret';
    }

    function fill(data) {
        saved = data;
        for (const [key, input] of Object.entries(fields)) input.value = data?.[key] ?? '';
        clearSecret = false;
        secret.value = '';
        linkValues = parseResource(fields.documentUrl.value) || {};
        updateResourceHelp(linkValues.kind ? linkValues : null);
        updateControls();
    }

    async function requestSettings(method, patch, signal) {
        const timeout = AbortSignal.timeout(method === 'PATCH' ? 20000 : 10000);
        const options = { method, cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
        if (patch) {
            options.headers = { 'Content-Type': 'application/json' };
            options.body = JSON.stringify(patch);
        }
        const response = await fetch('/api/settings/feishu', options);
        const data = await response.json().catch(() => {
            if (options.signal.aborted) throw options.signal.reason;
            return null;
        });
        if (!response.ok) throw new Error(data?.error || `设置请求失败（HTTP ${response.status}）。`);
        if (typeof data?.hasAppSecret !== 'boolean' || Object.keys(fields).some((key) => typeof data[key] !== 'string')) {
            throw new Error('设置服务返回的数据无效。');
        }
        return { ...Object.fromEntries(Object.keys(fields).map((key) => [key, data[key]])), hasAppSecret: data.hasAppSecret };
    }

    function requestError(error) {
        if (error.name === 'TimeoutError') return '请求超时，请重试。';
        if (error instanceof TypeError) return '无法连接设置服务，请重试。';
        return error.message;
    }

    async function load() {
        loadController?.abort();
        const controller = new AbortController();
        loadController = controller;
        retryButton.hidden = true;
        fill(null);
        setStatus('正在读取设置…');
        try {
            const data = await requestSettings('GET', null, controller.signal);
            if (controller.signal.aborted) return;
            fill(data);
            setStatus();
        } catch (error) {
            if (controller.signal.aborted) return;
            setStatus(requestError(error), 'error');
            retryButton.hidden = false;
        } finally {
            if (loadController === controller) {
                loadController = null;
                updateControls();
            }
        }
    }

    function open() {
        if (dialog.open) return;
        const active = document.activeElement;
        returnFocus = active instanceof HTMLElement && active !== document.body ? active : trigger;
        dialog.showModal();
        if (!saving) {
            advanced.open = false;
            void load();
        }
    }

    trigger.addEventListener('click', open);
    byId('closeSettings').addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') event.stopPropagation();
    });
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        loadController?.abort();
        secret.value = '';
        (returnFocus?.isConnected ? returnFocus : trigger).focus({ preventScroll: true });
    });
    retryButton.addEventListener('click', load);

    if (window.electronAPI?.onOpenSettings) {
        window.electronAPI.onOpenSettings(open);
    } else {
        document.addEventListener('keydown', (event) => {
            if (event.key !== ',' || !event.ctrlKey || event.altKey || event.shiftKey) return;
            event.preventDefault();
            open();
        });
    }

    fields.documentUrl.addEventListener('input', () => {
        const link = parseResource(fields.documentUrl.value.trim());
        for (const key of resourceFields) {
            if (link?.[key]) fields[key].value = link[key];
            else if (linkValues[key] && fields[key].value === linkValues[key]) fields[key].value = '';
        }
        linkValues = link || {};
        updateResourceHelp(link);
    });
    fields.documentUrl.addEventListener('change', () => updateResourceHelp(parseResource(fields.documentUrl.value.trim()), true));
    fields.appToken.addEventListener('input', () => updateResourceHelp(parseResource(fields.documentUrl.value.trim())));
    form.addEventListener('input', (event) => {
        if (event.target === secret && secret.value) clearSecret = false;
        setStatus();
        updateControls();
    });

    clearButton.addEventListener('click', () => {
        clearSecret = !clearSecret;
        secret.value = '';
        setStatus(clearSecret ? '保存后清除 App Secret。' : '');
        updateControls();
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (fieldset.disabled) return;
        if (!updateResourceHelp(parseResource(fields.documentUrl.value.trim()), true)) {
            fields.documentUrl.focus();
            return;
        }
        const patch = patchValues();
        if (!Object.keys(patch).length) return;
        saving = true;
        updateControls();
        setStatus('正在保存设置…');
        try {
            fill(await requestSettings('PATCH', patch));
            setStatus('飞书设置已保存。', 'success');
        } catch (error) {
            setStatus(requestError(error), 'error');
        } finally {
            saving = false;
            updateControls();
        }
    });
})();
