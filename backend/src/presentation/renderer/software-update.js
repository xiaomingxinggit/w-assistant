(() => {
    const api = window.electronAPI?.updates;
    if (!api) return;

    const byId = id => document.getElementById(id);
    const template = byId('softwareUpdateTemplate').content;
    const entry = template.getElementById('openSoftwareUpdate');
    const settings = template.getElementById('settingsSoftwareUpdate');
    byId('openSettings').after(entry);
    byId('playwrightCategory').after(settings);
    document.body.append(template);

    const dialog = byId('softwareUpdateDialog');
    const primary = byId('updatePrimary');
    const secondary = byId('updateSecondary');
    const dismiss = byId('updateDismiss');
    const autoCheck = byId('updateAutoCheck');
    const progress = byId('updateProgress');
    const clean = value => String(value ?? '').replace(/\u00b7/g, ' ');
    const mb = bytes => (bytes / 1048576).toFixed(1) + ' MB';
    let info;
    let pending = false;
    let saving = false;
    let error = '';

    function setText(element, value) {
        if (element.textContent !== value) element.textContent = value;
    }

    function render() {
        const { phase, current, mode, version, size, received = 0, message } = info ?? {};
        const available = phase === 'available';
        const downloading = phase === 'downloading';
        const ready = phase === 'ready';
        const label = downloading ? '正在下载' : ready ? '更新就绪' : available ? '有新版本' : '软件更新';
        const highlighted = available || downloading || ready;
        setText(entry.querySelector('span'), label);
        entry.setAttribute('aria-label', highlighted ? '软件更新，' + label : label);
        entry.classList.toggle('update-available', highlighted);
        const edition = mode === 'portable' ? '免安装版' : mode === 'installer' ? '安装版' : '本地运行';
        setText(byId('updateVersion'), info ? 'w-小助手 ' + clean(current) + ' ' + edition : 'w-小助手');

        const status = {
            checking: '正在检查更新…',
            latest: '已是最新版本',
            available: '发现新版本 ' + clean(version),
            downloading: '正在下载 ' + clean(version),
            ready: '已校验版本 ' + clean(version),
            installing: '正在准备重启…',
            error: '未能检查更新'
        };
        const title = !info ? (error ? '' : '正在读取版本…') : !mode ? '当前运行方式不支持更新' : status[phase];
        byId('updateSummary').hidden = !title;
        setText(byId('updateStatus'), title || '');
        progress.hidden = !downloading;
        let detail = '';
        if (downloading) {
            if (size > 0) {
                progress.max = size;
                progress.value = received;
                detail = Math.floor(progress.value * 100 / size) + '%  ' + mb(received) + ' / ' + mb(size);
            } else {
                progress.removeAttribute('value');
                detail = '已下载 ' + mb(received);
            }
        } else if (available) {
            detail = (size > 0 ? mb(size) + '  ' : '') + '下载后将校验安装包';
        } else if (ready && !message) {
            detail = '重启前请保存未提交的内容。';
        }
        byId('updateDetail').hidden = !detail;
        setText(byId('updateDetail'), detail);
        setText(byId('updateError'), clean(error || message));
        byId('updateError').hidden = !error && !message;
        byId('updateAutoRow').hidden = !mode;
        if (!saving) autoCheck.checked = Boolean(info?.autoCheck);
        autoCheck.disabled = saving;
        setText(dismiss, downloading ? '后台下载' : '关闭');
        secondary.hidden = !available && !ready;
        setText(secondary, ready && message ? '重新下载' : '检查更新');
        primary.hidden = !info ? !error : !mode || downloading || phase === 'installing';
        setText(primary, !info ? '重试' : ready ? '重启并更新' :
            available ? (message ? '重新下载' : '下载更新') : '检查更新');
        secondary.disabled = primary.disabled = pending || phase === 'checking';
    }

    async function run(action, ...args) {
        const previous = info;
        const preference = action === 'setAutoCheck';
        const reading = action === 'state';
        if (preference) saving = true;
        else if (!reading) pending = true;
        error = '';
        render();
        try {
            const next = await api[action](...args);
            // 读取或保存期间收到的下载进度可能比 IPC 返回的快照更新。
            if (info === previous) info = next;
            else if (preference) info = { ...info, autoCheck: next.autoCheck };
        } catch {
            if (reading && info) return;
            error = reading ? '无法读取当前版本。' :
                preference ? '自动检查设置未保存。' : '更新操作未完成，请重试。';
        } finally {
            if (preference) saving = false;
            else if (!reading) pending = false;
            render();
        }
    }

    function open() {
        if (dialog.open) return;
        if (document.activeElement === document.body) entry.focus({ preventScroll: true });
        dialog.showModal();
    }
    entry.addEventListener('click', open);
    settings.addEventListener('click', open);
    byId('closeSoftwareUpdate').addEventListener('click', () => dialog.close());
    dismiss.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => event.stopPropagation());
    primary.addEventListener('click', () => {
        if (!info) return run('state');
        return run(info.phase === 'ready' ? 'install' : info.phase === 'available' ? 'download' : 'check');
    });
    secondary.addEventListener('click', () => run(info.phase === 'ready' && info.message ? 'download' : 'check'));
    autoCheck.addEventListener('change', () => run('setAutoCheck', autoCheck.checked));
    const offOpen = api.onOpen(open);
    const offChange = api.onChange(next => {
        info = next;
        error = '';
        render();
    });
    window.addEventListener('pagehide', () => { offOpen(); offChange(); }, { once: true });
    void run('state');
})();
