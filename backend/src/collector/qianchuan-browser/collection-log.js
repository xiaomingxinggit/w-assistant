const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../../../package.json');

const maxBytes = 5 * 1024 * 1024;

function safeMessage(message) {
    if (!message) return;
    // 仅允许总控自己的进度和提示，避免输出第三方异常中的地址、凭据和标识符。
    const text = String(message).slice(0, 240);
    const rest = text.replace(/Chrome|Playwright|Token|HTTP|ID|chikoku/g, '');
    if (!/[^\p{Script=Han}0-9 /（），。、-]|\d{7}/u.test(rest)) return text;
}

function createCollectionLog(dataDir, task) {
    const dir = path.join(dataDir, 'logs');
    const file = path.join(dir, 'qianchuan.log');
    let size;
    return (event, { message, ...fields } = {}) => {
        try {
            if (size === undefined) {
                fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
                size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
            }
            const time = new Date(Date.now() + 8 * 3600000).toISOString().replace('Z', '+08:00');
            const line = JSON.stringify({
                time, taskId: task.id, type: task.job.type, shopNumber: task.order[task.index] ? task.index + 1 : undefined,
                event, version: event === 'start' || event === 'resume' ? version : undefined,
                ...fields, message: safeMessage(message)
            }) + '\n';
            const bytes = Buffer.byteLength(line);
            if (size + bytes > maxBytes) {
                fs.renameSync(file, file + '.1');
                size = 0;
            }
            fs.appendFileSync(file, line, { mode: 0o600 });
            size += bytes;
        } catch {
            // 日志不可写时仍允许归档和断点续采。
            size = undefined;
        }
    };
}

function watchPage(page, role, log, isClosing) {
    if (!log || !page?.on) return;
    const closed = () => log('page_closed', { page: role, closing: isClosing() });
    const crashed = () => log('page_crashed', { page: role, closing: isClosing() });
    page.on('close', closed);
    page.on('crash', crashed);
    return () => {
        page.off('close', closed);
        page.off('crash', crashed);
    };
}

function watchSession(log, signal) {
    const pages = new Map();
    let browser, closing = false;
    const isClosing = () => closing || signal.aborted;
    const disconnected = () => log('disconnected', { closing: isClosing() });
    return {
        watch(page, role) {
            if (!page || pages.has(page)) return;
            pages.set(page, watchPage(page, role, log, isClosing));
            if (!browser) {
                browser = page.context?.()?.browser?.();
                browser?.on('disconnected', disconnected);
            }
        },
        closing(reason) {
            closing = true;
            log('session_close', { reason });
        },
        dispose() {
            for (const remove of pages.values()) remove?.();
            browser?.off('disconnected', disconnected);
        }
    };
}

module.exports = { createCollectionLog, watchSession, watchPage };
