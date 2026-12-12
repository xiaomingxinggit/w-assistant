const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function desktopReports(files = fs) {
    const file = require.resolve('../src/storage/industry');
    const load = vm.compileFunction(fs.readFileSync(file, 'utf8'), ['module', 'require'], { filename: file });
    const mod = { exports: {} };
    const localRequire = createRequire(file);
    load(mod, name => {
        if (name === 'node:sqlite') {
            throw Object.assign(new Error('No such built-in module: node:sqlite'), { code: 'ERR_UNKNOWN_BUILTIN_MODULE' });
        }
        return name === 'node:fs' ? files : localRequire(name);
    });
    return mod.exports.IndustryReports;
}

function temporaryDirectory(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'industry-storage-'));
    t.after(() => {
        assert.equal(path.dirname(dir), os.tmpdir());
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

const metadata = {
    kind: 'merchant', carrier: '不限', period: '近1天', category: '鞋靴箱包 / 鞋靴 / 女鞋',
    shop: '测试店铺', from: '2026-12-11', to: '2026-12-11', fetchedAt: '2026-12-13T01:10:10.000Z', rowCount: 1
};
const report = { ...metadata, columns: ['店铺名称', '店铺ID'], rows: [{ label: '1', values: ['鞋店', '123'] }] };

test('没有 SQLite 时榜单持久化，重启后按写入倒序列出元数据，按编号读取完整榜单', t => {
    const dir = temporaryDirectory(t);
    const Reports = desktopReports();
    const store = new Reports(dir);
    assert.deepEqual(store.list(), []);
    const first = store.save(report);
    const second = store.save({ ...report, carrier: '商品卡' });
    assert.notEqual(first, second);
    store.close();
    const restarted = new Reports(dir);
    assert.deepEqual(restarted.list(), [{ id: second, ...metadata, carrier: '商品卡' }, { id: first, ...metadata }]);
    assert.deepEqual(restarted.read(first), { id: first, ...report });
    assert.deepEqual(restarted.read(second), { id: second, ...report, carrier: '商品卡' });
    assert.equal(restarted.read('00000000-0000-0000-0000-000000000000'), null);
    restarted.close();
});

test('列表不加载详情，缺失或损坏的详情不影响其他榜单，拒绝非法编号', t => {
    const dir = temporaryDirectory(t);
    const Reports = desktopReports();
    const store = new Reports(dir);
    const first = store.save(report);
    const second = store.save(report);
    const filename = path.join(dir, 'industry_rankings', first + '.json');
    fs.writeFileSync(filename, '{');
    assert.deepEqual(store.list().map(item => item.id), [second, first]);
    assert.equal(store.read(first), null);
    fs.unlinkSync(filename);
    assert.equal(store.read(first), null);
    assert.deepEqual(store.list(), [{ id: second, ...metadata }]);
    assert.deepEqual(store.read(second), { id: second, ...report });
    fs.writeFileSync(path.join(dir, 'outside.json'), JSON.stringify(report));
    for (const id of ['../outside', '..\\outside', 'index', null, [second]]) assert.equal(store.read(id), null);
    store.close();
});

test('索引发布失败不会留下半份榜单，也不会破坏已有记录', t => {
    const dir = temporaryDirectory(t);
    const Reports = desktopReports();
    const store = new Reports(dir);
    const id = store.save(report);
    const folder = path.join(dir, 'industry_rankings');
    const before = fs.readdirSync(folder);
    const FailingReports = desktopReports({
        ...fs,
        renameSync(from, to) {
            if (path.basename(to) === 'index.json') throw new Error('模拟索引替换失败');
            return fs.renameSync(from, to);
        }
    });
    assert.throws(() => new FailingReports(dir).save(report), /模拟索引替换失败/);
    assert.deepEqual(fs.readdirSync(folder), before);
    assert.deepEqual(store.list(), [{ id, ...metadata }]);
    assert.deepEqual(store.read(id), { id, ...report });
    store.close();
});

test('索引损坏时拒绝覆盖旧数据', t => {
    const dir = temporaryDirectory(t);
    const Reports = desktopReports();
    const store = new Reports(dir);
    store.save(report);
    const filename = path.join(dir, 'industry_rankings', 'index.json');
    fs.writeFileSync(filename, '{');
    assert.throws(() => store.save(report));
    assert.equal(fs.readFileSync(filename, 'utf8'), '{');
    store.close();
});
