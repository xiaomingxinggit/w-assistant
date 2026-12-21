# Windows 软件更新实施计划

已完成 Windows x64 的双版本构建和隔离验证。

**目标** 同时交付可原地升级的安装版、免安装版和统一图标。

**架构** Electron 主进程管理更新和重启授权，预加载层仅提供固定动作。总控只显示状态，Windows 独立助手负责更新。兼容现有的便携版文件名和清单。

**工具** Node.js 22.13+、Electron、electron-builder、.NET Framework、Playwright。

**设计** [Windows 软件更新和应用图标](../specs/2026-12-21-desktop-updates-design.md)

## 约定

Windows x64，资源名为 `w-assistant-${version}-win-x64.exe` 和 `w-assistant-Setup-${version}-win-x64.exe`。状态含 current、mode、phase、version、size、received、message 和 autoCheck。文案以普通空格分隔。所有命令从 backend 运行。

## 验收要点

1. 非正式版、重定向、重复附件、错误摘要不得进入安装。
2. 取消、忙碌、下载失败和并发操作后可安全重试。
3. 旧进程退出、助手握手、改名、启动失败和启动回执。
4. 更新权限限于桌面主窗口本机页面，网页无特权。
5. 两个外层 EXE 和内部程序图标、版本及兼容清单一致。

### 1. 检查与下载

- [x] 用 tests/portable_update.test.js 先验证 `assert.equal((await manager.check()).phase, 'available')`，检查不下载、校验和失败重试。
- [x] 在 src/presentation/portable-update.js 实现 UpdateManager({ current, mode, root, fetch, notify }) 的 state、check()、download()、install(launch)、prune() 和 stop()。launch(mode, file, sha256) 由主进程传入。
- [x] 运行 node --test tests/portable_update.test.js tests/portable_fetch.test.js。

### 2. 独立助手

- [x] 先以 tests/update_install.test.js 覆盖 detectInstallation(runtime) 的两种模式及无效路径，验证助手校验、授权和恢复。
- [x] 实现 src/presentation/update-install.js、native/UpdateInstall.cs 和 scripts/build-update.js。launchUpdate(mode, file, sha256, runtime) 等待授权确认，acknowledgeUpdate(token, runtime) 在主窗口载入后写回执。
- [x] 运行 node --test tests/update_install.test.js。

### 3. 总控

- [x] 编写 tests/software_update.e2e.js，通过真实页面验证入口、弹窗、进度与错误。
- [x] 在 src/presentation/renderer/index.html、software-update.js、software-update.css 使用 /logo.jpg 和 window.electronAPI.updates 的 state、check、download、install、setAutoCheck、onChange、onOpen。
- [x] 运行 node --test tests/software_update.e2e.js。

### 4. 集成、打包和验证

- [x] 测试主窗口 IPC、自动检查、任务互斥、菜单与安装确认，更新 src/presentation/main.js、preload.js 和 src/collector/server.js。
- [x] 更新 package.json、构建脚本和 README。校验打包结果、应用图标、版本及旧客户端清单。
- [x] 运行 npm test、npm run build:win、node --test tests/desktop_package.e2e.js，检查前端回归和实际界面。
