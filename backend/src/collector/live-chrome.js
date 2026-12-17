const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const { chromeExecutable } = require('./live-browser');

async function localPort() {
    const server = net.createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    return port;
}

async function launchChrome(profile, { args = [], signal } = {}) {
    const { chromium } = require('playwright-core');
    const file = await chromeExecutable();
    const port = await localPort();
    signal?.throwIfAborted();
    const child = spawn(file, [
        '--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port,
        '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-mode',
        '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
        ...args, 'about:blank'
    ], { shell: false, stdio: 'ignore' });
    await once(child, 'spawn');
    const exited = once(child, 'exit');
    const running = () => child.exitCode === null && child.signalCode === null;
    let browser;
    try {
        const deadline = Date.now() + 20000;
        while (running() && Date.now() < deadline) {
            signal?.throwIfAborted();
            browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, {
                timeout: 2500, noDefaults: true
            }).catch(() => null);
            if (browser) break;
            await delay(180, undefined, { signal });
        }
        if (!browser || !running()) throw new Error('请关闭该店旧的 Chrome 窗口后重试');
        const session = await browser.newBrowserCDPSession();
        // 随机端口在 Chrome 监听前有短暂空窗，必须核对浏览器进程，避免接管其它窗口。
        const { processInfo } = await session.send('SystemInfo.getProcessInfo');
        if (!processInfo.some(p => p.type === 'browser' && p.id === child.pid)) {
            throw new Error('未能确认专用 Chrome 进程');
        }
        const context = browser.contexts()[0];
        if (!context) throw new Error('未找到专用 Chrome 窗口');
        let closing;
        async function shutdown() {
            if (running()) await session.send('Browser.close').catch(() => {});
            await browser.close().catch(() => {});
            if (running()) await Promise.race([exited, delay(5000, undefined, { ref: false })]);
            if (running()) throw new Error('Chrome 仍在关闭，请稍后重试');
        }
        return { context, close: () => closing ??= shutdown().catch(error => {
            closing = undefined;
            throw error;
        }) };
    } catch (error) {
        await browser?.close().catch(() => {});
        if (running()) child.kill();
        throw error;
    }
}

module.exports = { launchChrome };
