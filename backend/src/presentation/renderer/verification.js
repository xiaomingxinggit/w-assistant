(() => {
    const get = id => document.getElementById(id);
    const banner = get('verificationNotice');
    const stop = get('verificationStop');
    const title = document.title;
    let owner;
    stop.addEventListener('click', () => owner?.());

    window.bindVerification = (name, site, stopTask) => (task, pending, error) => {
        if (task?.state !== 'running' || !task.waitingForVerification) {
            if (owner === stopTask) {
                owner = null;
                banner.hidden = true;
                document.title = title;
            }
            return;
        }
        if (owner !== stopTask) {
            owner = stopTask;
            document.title = '【待验证】' + title;
            get('verificationTitle').textContent = name + (window.electronAPI?.browser ? '等待登录或验证' : '遇到滑块验证码，已暂停采集');
        }
        const hint = (window.electronAPI?.browser ? '请在内置浏览器完成操作，核对店铺后会自动继续。' :
            '请在 Chrome 的' + site + '页面手动验证，系统核对店铺后会自动继续。') + (error || '');
        if (get('verificationHint').textContent !== hint) get('verificationHint').textContent = hint;
        stop.disabled = pending;
        banner.hidden = false;
    };
})();
