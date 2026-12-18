const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const os = require('node:os');
const { ReportError } = require('./qianchuan-browser/network');

const phases = new Map([
    ['FOCUS', '请点击钉钉主窗口'],
    ['READY', '正在搜索全新直播间排班表'],
    ['OPENED', '已打开钉钉排班表'],
    ['REFRESH', '正在刷新钉钉排班表'],
    ['DOWNLOAD', '正在下载排班表'],
    ['SAVED', '正在校验排班表']
]);

async function downloadRoster(file, { signal, progress }) {
    const unavailable = new ReportError('无法启动钉钉下载组件，请检查 Windows 运行环境。');
    let executable;
    try {
        executable = process.versions.electron && !process.defaultApp
            ? path.join(process.resourcesPath, 'native', 'ReadRoster.exe')
            : await require('../../scripts/build-roster').buildRoster(signal);
    } catch {
        signal.throwIfAborted();
        throw unavailable;
    }
    signal.throwIfAborted();
    await new Promise((resolve, reject) => {
        const child = spawn(executable, [path.basename(file)], {
            signal, windowsHide: true, timeout: 55000, stdio: ['ignore', 'pipe', 'ignore'],
            env: { ...process.env, TMP: os.tmpdir() }
        });
        let saved = false, failure;
        const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
        lines.on('line', line => {
            if (signal.aborted) return;
            if (line === 'SAVED') saved = true;
            if (line.startsWith('ERROR ')) failure = new ReportError(line.slice(6));
            if (phases.has(line)) progress(phases.get(line));
        });
        child.on('error', () => { failure = unavailable; });
        child.once('close', code => {
            if (signal.aborted) return reject(signal.reason);
            if (code === 0 && saved && !failure) return resolve();
            reject(failure || new ReportError('钉钉下载未完成，请检查登录状态和前台窗口。'));
        });
    });
}

module.exports = { downloadRoster };
