const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const build = require('../scripts/build-roster');

async function helper(t, source) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-roster-helper-'));
    const program = path.join(directory, 'helper.cjs');
    const file = path.join(os.tmpdir(), 'w-assistant', 'roster', 'roster-' + 'a'.repeat(32) + '.xlsx');
    const controller = new AbortController();
    const phases = [];
    await fs.writeFile(program, source);
    t.mock.method(build, 'buildRoster', async () => process.execPath);
    const spawn = childProcess.spawn;
    t.mock.method(childProcess, 'spawn', (exe, args, options) => {
        assert.equal(exe, process.execPath);
        return spawn(exe, [program, ...args], options);
    });
    const modulePath = require.resolve('../src/collector/dingtalk-download');
    delete require.cache[modulePath];
    const { downloadRoster } = require(modulePath);
    t.after(() => {
        delete require.cache[modulePath];
        return fs.rm(directory, { recursive: true, force: true, maxRetries: 5 });
    });
    const run = (onProgress = () => {}) => downloadRoster(file, {
        signal: controller.signal,
        progress(phase) {
            phases.push(phase);
            onProgress();
        }
    });
    return { run, controller, phases, directory };
}

test('下载助手只接收本次文件名，逐行报告阶段并要求另存为确认', async t => {
    const { run, phases } = await helper(t, String.raw`
        if (process.argv[2] !== 'roster-' + 'a'.repeat(32) + '.xlsx') process.exit(2);
        process.stdout.write('FOCUS\r\nREADY\r\nOPENED\nREFRESH\nDOWNLOAD\nSAVED\n');
    `);
    await run();
    assert.deepEqual(phases, [
        '请点击钉钉主窗口', '正在搜索全新直播间排班表', '已打开钉钉排班表',
        '正在刷新钉钉排班表', '正在下载排班表', '正在校验排班表'
    ]);
});

test('取消后等待助手归还窗口，忽略迟到的成功标记', async t => {
    const { run, controller, phases, directory } = await helper(t, `
        process.stdin.once('data', chunk => {
            if (chunk.toString().trim() !== 'STOP') process.exit(2);
            console.log('SAVED');
            setTimeout(() => {
                require('node:fs').writeFileSync(__dirname + '/restored', 'ok');
                process.exit(0);
            }, 50);
        });
        console.log('READY');
        setTimeout(() => process.exit(3), 2500);
    `);
    await assert.rejects(run(() => controller.abort()), { name: 'AbortError' });
    assert.equal(await fs.readFile(path.join(directory, 'restored'), 'utf8'), 'ok');
    assert.deepEqual(phases, ['正在搜索全新直播间排班表']);
});

test('原生超时不被迟到的成功标记覆盖', async t => {
    const { run } = await helper(t, "console.log('TIMEOUT'); console.log('SAVED');");
    await assert.rejects(run(), /超时/);
});

test('缺少保存确认时不能把正常退出当作下载成功', async t => {
    const { run } = await helper(t, "console.log('DOWNLOAD')");
    await assert.rejects(run(), /未完成/);
});
