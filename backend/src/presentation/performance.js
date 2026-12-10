const fs = require('node:fs/promises');
const path = require('node:path');

const defaultProjectDir = path.resolve(__dirname, '../../../../ChromeExTest');
const appPage = 'options/options.html';
const contentTypes = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.jpg': 'image/jpeg'
};
const appFiles = new Set([
    appPage,
    'options/options.css',
    'options/console.css',
    'options/console.js',
    'options/duration.js',
    'options/compare.js',
    'options/fulltime-parttime.js',
    'options/fulltime-parttime-money.js',
    'options/theme-chrome.js',
    'options/logo.jpg',
    'vendor/xlsx.bundle.min.js',
    'vendor/exceljs.min.js',
    'vendor/echarts.min.js'
]);
const embedFiles = new Set(['performance.css', 'performance-analysis.css', 'performance-charts.js']);

const themeScript = `<script src="/performance/embed.js"></script>`;
const embedScript = `
window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== window.location.origin) return;
    const { type, theme } = event.data || {};
    if (type === 'performance-theme' && (theme === 'dark' || theme === 'light')) {
        document.documentElement.dataset.theme = theme;
    }
});

for (const upload of document.querySelectorAll('.file-input-box')) {
    upload.setAttribute('role', 'button');
    upload.tabIndex = 0;
    upload.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        upload.click();
    });
}`;
const embedStyles = `<link rel="stylesheet" href="/theme.css">
    <link rel="stylesheet" href="/performance/performance.css">
    <link rel="stylesheet" href="/performance/performance-analysis.css">`;
const missingPage = `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>业绩汇总暂不可用</title>
<link rel="stylesheet" href="/theme.css">
<style>
    body { padding: 24px; color: var(--text-main); font: 14px/1.5 var(--font-body); }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0; color: var(--text-muted); }
</style>
<h1>业绩汇总暂不可用</h1>
<p>请确认 ChromeExTest 项目目录存在。</p>
${themeScript}
</html>`;

function adaptCopy(source) {
    return source.replaceAll('千川自动化', '业绩计算').replace(/ *\u00b7 */g, ' ');
}

const readHourlyCsv = 'XLSX.read((await file.text()).replace(/^\\uFEFF/, ""), { type: "string", raw: true })';

function adaptConsole(source) {
    return source
        .replace('input.accept = ".xlsx,.xls";',
            'input.accept = kind === "qianchuan" ? ".xlsx,.xls,.csv" : ".xlsx,.xls";')
        .replace('if (!isExcelFile(file)) {',
            'const allowHourlyCsv = input.accept.split(",").includes(".csv");\n' +
            '      if (!isExcelFile(file) && !(allowHourlyCsv && /\\.csv$/i.test(file.name))) {')
        .replace('setStatus("文件格式不支持，请上传 .xlsx 或 .xls 文件。", "err");',
            'setStatus(allowHourlyCsv ? "请选择 .xlsx、.xls 或 .csv 文件。" : "文件格式不支持，请上传 .xlsx 或 .xls 文件。", "err");')
        .replace(/(async function loadQianchuanData\(file\) \{\r?\n    const workbook = )await readWorkbook\(file\);/,
            '$1/\\.csv$/i.test(file.name) ? ' + readHourlyCsv + ' : await readWorkbook(file);');
}

function adaptHourlyAnalysis(source) {
    return source.replace(
        /    const buffer = await file\.arrayBuffer\(\);\r?\n    const workbook = XLSX\.read\(buffer, \{ type: "array", cellDates: false \}\);/,
        '    const workbook = /\\.csv$/i.test(file.name)\n' +
        '      ? ' + readHourlyCsv + '\n' +
        '      : XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: false });'
    );
}

function adaptPage(source) {
    return adaptCopy(source)
        .replace('</head>', `${embedStyles}\n  </head>`)
        .replace('<span class="qc-subtle-note">纯前端本地处理</span>', '')
        .replace('>1. 排班表<', '>排班表<')
        .replace('>2. 千川小时级明细<', '>千川小时级明细<')
        .replace('>至少上传 1 个直播间<', '>小时明细可从油猴导出<')
        .replace('>Sheet 名称<', '>工作表<')
        .replace('数据源文件管理与 Sheet 选定（已支持自动解析与本地匹配）', '对账文件')
        .replace('aria-label="自动化总控与文件暂存"', 'aria-label="文件暂存与结果"')
        .replace('<script src="console.js"></script>', '<script src="/performance/performance-charts.js"></script>\n    $&')
        .replace('<script src="options.js"></script>', themeScript);
}

async function servePerformance(req, res, pathname, projectDir = defaultProjectDir) {
    const host = req.headers.host || '';
    const localHost = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host);
    const localAddress = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!localHost || !localAddress) {
        res.writeHead(403).end('Performance is available on the local collector only');
        return;
    }
    if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' }).end();
        return;
    }

    const file = pathname.slice('/performance/'.length);
    if (file === 'embed.js') {
        res.writeHead(200, { 'Content-Type': contentTypes['.js'] }).end(embedScript);
        return;
    }
    const embedAsset = embedFiles.has(file);
    if (!embedAsset && !appFiles.has(file)) {
        res.writeHead(404).end();
        return;
    }

    const contentType = contentTypes[path.extname(file)];
    res.setHeader('Content-Type', contentType);
    if (file === appPage) {
        const assets = `http://${host}/performance/`;
        res.setHeader('Content-Security-Policy', [
            "default-src 'none'", `script-src ${assets}`,
            `style-src ${assets} http://${host}/theme.css 'unsafe-inline'`,
            `img-src ${assets} data: blob:`, "base-uri 'none'", "form-action 'none'",
            "frame-ancestors 'self'", 'sandbox allow-scripts allow-downloads'
        ].join('; '));
    }

    try {
        const source = await fs.readFile(embedAsset ? path.join(__dirname, 'renderer', file) :
            path.resolve(projectDir || defaultProjectDir, file));
        if (file === appPage) {
            res.end(adaptPage(source.toString('utf8')));
        } else if (file.startsWith('options/') && file.endsWith('.js')) {
            const script = adaptCopy(source.toString('utf8'));
            if (file === 'options/console.js') res.end(adaptConsole(script));
            else if (file === 'options/fulltime-parttime-money.js') res.end(adaptHourlyAnalysis(script));
            else res.end(script);
        } else {
            res.end(source);
        }
    } catch {
        if (file === appPage) {
            res.writeHead(503).end(missingPage);
        } else {
            res.writeHead(404).end();
        }
    }
}

module.exports = { servePerformance };
