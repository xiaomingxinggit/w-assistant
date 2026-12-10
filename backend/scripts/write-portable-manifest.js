const { createHash, randomUUID } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { rename, rm, stat, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { version } = require('../package.json');

const maxSize = 512 * 1024 * 1024;
const dist = path.resolve(__dirname, '../dist');

async function writePortableManifest() {
    const executable = path.join(dist, `w-assistant-${version}-win-x64.exe`);
    const file = await stat(executable);
    const { size } = file;
    if (!file.isFile() || size <= 0 || size > maxSize) throw new Error(`无效的 Windows x64 便携版文件 ${executable}`);

    const hash = createHash('sha256');
    let bytesRead = 0;
    for await (const chunk of createReadStream(executable)) {
        bytesRead += chunk.length;
        if (bytesRead > size) throw new Error('计算 SHA-256 时便携版文件大小已变化');
        hash.update(chunk);
    }
    if (bytesRead !== size) throw new Error('计算 SHA-256 时便携版文件大小已变化');

    const manifest = path.join(dist, 'portable-update.json');
    const temporary = `${manifest}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporary, JSON.stringify({ version, size, sha256: hash.digest('hex') }) + '\n', { flag: 'wx' });
        await rename(temporary, manifest);
    } finally {
        await rm(temporary, { force: true });
    }
}

writePortableManifest().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
