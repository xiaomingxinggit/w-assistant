const { execFileSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

function buildUpdate(directory = path.resolve(__dirname, '../dist/native')) {
    const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const source = path.resolve(__dirname, '../native/UpdateInstall.cs');
    const output = path.resolve(directory, 'UpdateInstall.exe');
    mkdirSync(directory, { recursive: true });
    execFileSync(compiler, [
        '/nologo', '/optimize+', '/platform:x64', '/codepage:65001', '/utf8output',
        '/r:System.Windows.Forms.dll', '/out:' + output, source
    ], { stdio: 'inherit', windowsHide: true, timeout: 30000 });
    return output;
}

if (require.main === module) buildUpdate(process.argv[2]);

module.exports = { buildUpdate };
