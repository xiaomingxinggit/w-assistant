const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { launchChrome } = require('../src/collector/live-chrome');

test('本机 Chrome 接管仅连接专用子进程，独立关闭，重启复用资料', { timeout: 50000 }, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'owned-chrome-'));
    const sessions = [];
    t.after(async () => {
        await Promise.all(sessions.map(session => session.close()));
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 4 });
    });
    const open = async name => {
        const session = await launchChrome(path.join(dir, name), {
            args: ['--headless=new', '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking']
        });
        sessions.push(session);
        await session.context.route('**/*', route => route.fulfill({ body: '<p>隔离测试</p>', contentType: 'text/html' }));
        const page = session.context.pages()[0];
        await page.goto('https://compass.jinritemai.com/shop/live-overview');
        return { page, close: session.close };
    };
    const [a, b] = await Promise.all([open('一店'), open('二店')]);
    await a.page.evaluate(() => localStorage.setItem('name', '一店'));
    const read = page => page.evaluate(() => localStorage.getItem('name'));
    assert.equal(await read(b.page), null);
    await Promise.all([a.close(), a.close()]);
    assert.ok(a.page.isClosed());
    assert.equal(await read(b.page), null);
    const reopened = await open('一店');
    assert.equal(await read(reopened.page), '一店');
});
