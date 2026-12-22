const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

function fakeDrive({ appId, ownerId, appSecret, roster, sheet }) {
    const root = 'nodAppRoot';
    const workspace = { folderToken: 'fldAssistant', folderUrl: 'https://example.feishu.cn/drive/folder/fldAssistant' };
    const files = new Map(), uploads = new Map(), writes = [], downloads = [];
    const ok = data => Response.json({ code: 0, data });
    const sign = text => createHmac('sha256', appSecret).update(text).digest('hex');
    function add(type, token, name, parent = workspace.folderToken) {
        files.set(token, { type, token, name, parent_token: parent, owner_id: appId });
        return files.get(token);
    }
    function folder() {
        add('folder', workspace.folderToken, '小助手同步', root).url = workspace.folderUrl;
    }
    function store(name, content) {
        const token = 'boxProof' + (uploads.size + 1);
        add('file', token, name, root);
        uploads.set(token, content);
        return token;
    }
    function seed(slot, value) {
        const record = { version: 1, appId, ownerId, root, folderToken: workspace.folderToken, slot, value };
        const proof = sign('w-assistant/drive/' + JSON.stringify(record));
        return store('w-assistant-v1-' + slot + '.json', JSON.stringify({ ...record, proof }));
    }
    function seedSheet(value, generation = 1) {
        add('sheet', value.sheetToken, '直播间排班表');
        seed('sheet-' + generation, { tabIds: ['feb'], ...value });
    }
    if (roster) {
        folder();
        seed('workspace', workspace);
        add('bitable', roster.appToken, '直播间排班表');
        seed('roster', roster);
        if (sheet) seedSheet(sheet);
    }
    const drive = { workspace, root, files, uploads, downloads, writes, add, seed, seedSheet, handle, sign };
    async function handle(url, { method, body }) {
        const { pathname, searchParams } = new URL(url);
        const path = pathname.slice('/open-apis'.length);
        if (path === '/drive/explorer/v2/root_folder/meta') return ok({ token: root });
        if (path === '/drive/v1/files') {
            assert.equal(method, 'GET');
            const parent = searchParams.get('folder_token') || root;
            const matches = [...files.values()].filter(item => item.parent_token === parent);
            const start = Number(searchParams.get('page_token')) || 0;
            const size = Math.min(drive.pageSize || 200, Number(searchParams.get('page_size')) || 100);
            const page = matches.slice(start, start + size);
            const more = start + page.length < matches.length;
            return ok({ files: page, has_more: more, next_page_token: more ? String(start + page.length) : '' });
        }
        if (path === '/drive/v1/files/create_folder') {
            assert.equal(method, 'POST');
            assert.deepEqual(JSON.parse(body), { name: '小助手同步', folder_token: '' });
            writes.push('folder');
            folder();
            return ok({ token: workspace.folderToken, url: workspace.folderUrl });
        }
        if (path === '/drive/v1/permissions/' + workspace.folderToken + '/members') {
            assert.equal(method, 'POST');
            assert.equal(searchParams.get('type'), 'folder');
            assert.equal(searchParams.get('need_notification'), 'false');
            const member = { member_type: 'openid', member_id: ownerId, type: 'user', perm: 'view' };
            assert.deepEqual(JSON.parse(body), member);
            writes.push('share');
            return ok({ member });
        }
        if (path === '/drive/v1/files/upload_all') {
            assert.equal(method, 'POST');
            assert.equal(body.get('parent_type'), 'explorer');
            assert.equal(body.get('parent_node'), root);
            const name = body.get('file_name');
            const file = body.get('file');
            assert.equal(file.name, name);
            assert.equal(String(file.size), body.get('size'));
            const text = await file.text();
            assert.ok(!text.includes(appSecret));
            writes.push(name);
            return ok({ file_token: store(name, text) });
        }
        if (path.startsWith('/drive/v1/files/') && path.endsWith('/download')) {
            const token = path.split('/')[4];
            downloads.push(token);
            if (!uploads.has(token)) return new Response('', { status: 404 });
            return new Response(uploads.get(token));
        }
        return null;
    }
    return drive;
}

module.exports = { fakeDrive };
