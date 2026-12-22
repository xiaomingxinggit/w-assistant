const { execFile } = require('node:child_process');
const { mkdir, stat } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const sources = ['ReadRoster', 'DingTalkWindow', 'WindowSignals', 'RosterSearch', 'RosterPreview']
    .map(name => path.resolve(__dirname, '../native', name + '.cs'));

async function compileRoster(output, signal, ...extraArgs) {
    const framework = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
    const types = path.join(process.env.SystemRoot, 'System32', 'WinMetadata');
    await mkdir(path.dirname(output), { recursive: true });
    await promisify(execFile)(path.join(framework, 'csc.exe'), [
        '/nologo', '/optimize+', '/platform:x64', '/codepage:65001', '/utf8output', '/out:' + output,
        '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:Accessibility.dll', '/r:System.IO.Compression.dll',
        ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map(lib => '/r:' + path.join(framework, 'WPF', lib + '.dll')),
        ...['System.Runtime', 'System.Runtime.WindowsRuntime', 'System.Runtime.InteropServices.WindowsRuntime']
            .map(lib => '/r:' + path.join(framework, lib + '.dll')),
        ...['Foundation', 'Graphics', 'Globalization', 'Storage', 'Media'].map(lib => '/r:' + path.join(types, 'Windows.' + lib + '.winmd')),
        ...sources, ...extraArgs
    ], { windowsHide: true, timeout: 30000, signal });
}

async function buildRoster(signal) {
    const output = path.resolve(__dirname, '../dist/native/ReadRoster.exe');
    const built = await stat(output).catch(() => null);
    const inputs = await Promise.all([...sources, __filename].map(file => stat(file)));
    if (!built?.size || inputs.some(input => input.mtimeMs > built.mtimeMs)) {
        await compileRoster(output, signal);
    }
    return output;
}

if (require.main === module) {
    buildRoster().catch(error => {
        console.error(error.stdout || error.message);
        process.exitCode = 1;
    });
}

module.exports = { buildRoster, compileRoster };
