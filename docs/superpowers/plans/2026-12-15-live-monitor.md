# Live Monitor Implementation Plan

**Goal** 将三家店的直播大屏分配给三个浏览器并自动启动采集。

**Architecture** 本机 CollectorServer 在成功监听后恢复启动设置。油猴向同一服务登记大屏，复用现有 ScriptCommands 队列和回执。

**Tech Stack** Node.js、Windows、Electron、原生 HTML/CSS/JS、Tampermonkey。

**Spec** [直播监控多浏览器启动](../specs/2026-12-15-live-monitor-design.md)

## Global Constraints

仅允许本机总控启动固定浏览器与罗盘网址。三路独立，保留手动监控和千川既有行为。本次交付源码，不启动应用、不执行测试、不构建 EXE。

## Review Focus

- 未安装的浏览器应独立报错。
- 重复点击不能重复打开正在接入的大屏。
- 过期标记和重复房间不能触发自动指令。
- 未收到指标回执不能下发商品指令。
- 刷新总控、切换面板和保存配置不能误触发启动。

## Tasks

- [x] 在 backend/src/collector/live-browser.js 实现 openLiveBrowser(browser, roomId, token)，查找固定安装路径并使用独立参数启动。
- [x] 在 backend/src/collector/live-monitor.js 管理三路状态、设置和超时，接入 server.js 与 commands.js 的本机路由。在 backend/tests/live_monitor.test.js 编写并发、重复启动、回执及错误用例。
- [x] 在 frontend/src/douyin_sentinel.user.js 识别带标记的首页、大屏和加载状态。手动打开的大屏保留原逻辑。
- [x] 在 backend/src/presentation/renderer 的 index.html、live-monitor.js、live-monitor.css 重构控制区与指标表，更新 README.md 与 frontend/README.md。
- [ ] 目标机后续验证三浏览器同时接入、缺少安装、房间变更、断开重试、刷新、双主题和商品排序。
