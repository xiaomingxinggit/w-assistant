# Browser Setup Implementation Plan

**Goal** 在直播监控页一键打开三个脚本安装页，按浏览器提示缺少的 Playwright 扩展。

**Architecture** 本机总控复用浏览器启动器和同源路由。检测与直播接入状态独立。

**Tech Stack** Windows、Node.js、原生 HTML/CSS/JS、Playwright。

**Spec** [浏览器安装快捷方式](../specs/2026-12-15-browser-setup-design.md)

## Global Constraints

只打开固定地址，用户确认安装。保留原来的启动行为，禁用跨站写入。

## Review Focus

缺少单个浏览器、残留扩展文件、配置不可读、跨站请求和重复点击都需要独立验证。

## Tasks

- [x] 在 backend/src/collector/playwright-extension.js 检测安装状态，用 playwright_extension.test.js 覆盖残留文件和配置异常。
- [x] 在 live-browser.js 复用启动逻辑，用 live_browser.test.js 验证浏览器、参数和固定地址。
- [x] 在 server.js 与 qianchuan-browser/routes.js 接入 /api/control/browser-setup，用 browser_setup.test.js 验证部分失败、参数和同源限制。
- [x] 在 renderer 的 index.html 与 live-monitor.js、live-monitor.css 增加操作和提示。用 browser_setup.e2e.js 验证点击、重新检测和监控互不干扰。更新 README.md 并运行后端测试。
