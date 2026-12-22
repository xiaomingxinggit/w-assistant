const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const os = require('node:os');
const { ReportError } = require('./qianchuan-browser/network');

const timeoutMs = 55000;
const phases = new Map([
    ['FOCUS', '请点击钉钉主窗口'],
    ['READY', '正在搜索全新直播间排班表'],
    ['OPENED', '已打开钉钉排班表'],
    ['REFRESH', '正在刷新钉钉排班表'],
    ['DOWNLOAD', '正在下载排班表'],
    ['SAVED', '正在校验排班表']
]);

async function downloadRoster(file, { signal, progress }) {
    signal.throwIfAborted();
    const unavailable = new ReportError('无法启动钉钉下载组件，请检查 Windows 运行环境。');
    const timedOut = new ReportError('等待钉钉下载超时，请检查登录状态后重试。');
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
            windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
            env: { ...process.env, TMP: os.tmpdir(), W_ASSISTANT_ROSTER_TIMEOUT_MS: String(timeoutMs) }
        });
        let saved = false, failure, forceStop;
        const deadline = setTimeout(() => {
            failure = timedOut;
            child.kill();
        }, timeoutMs);
        // Windows 直接终止进程会跳过原生 finally。先让助手恢复窗口，再兜底结束卡住的 UIA 调用。
        const stop = () => {
            child.stdin.end('STOP\n');
            forceStop = setTimeout(() => child.kill(), 2000);
        };
        child.stdin.on('error', () => {}); // 停止请求可能与进程退出同时发生。
        signal.addEventListener('abort', stop, { once: true });
        const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
        lines.on('line', line => {
            if (signal.aborted || failure) return;
            if (line === 'TIMEOUT') failure = timedOut;
            if (line === 'SAVED') saved = true;
            if (line.startsWith('ERROR ')) failure = new ReportError(line.slice(6).replaceAll('\u00b7', ' '));
            if (phases.has(line)) progress(phases.get(line));
        });
        child.on('error', () => { failure ||= unavailable; });
        child.once('close', code => {
            clearTimeout(deadline);
            clearTimeout(forceStop);
            signal.removeEventListener('abort', stop);
            if (signal.aborted) return reject(signal.reason);
            if (code === 0 && saved && !failure) return resolve();
            reject(failure || new ReportError('钉钉下载未完成，请检查登录状态和前台窗口。'));
        });
    });
}

module.exports = { downloadRoster };
