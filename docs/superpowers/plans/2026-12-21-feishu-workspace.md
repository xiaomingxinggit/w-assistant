# 飞书专用同步区实施计划

在当前工作区分工，按仓库测试驱动流程先验证失败再实现。命令在 backend 运行。

- [x] 在 tests/feishu-drive-fixture.js 模拟独立的应用根目录和目录成员，在 tests/feishu_workspace.test.js 验证只读发现、显式创建、签名、重名、分页及移出目录。实现 src/collector/feishu-workspace.js，运行 node --test tests/feishu_workspace.test.js。
- [x] 在 tests/feishu_connect.test.js 模拟本地数据丢失、凭证和索引异常。在 feishu-setup.js、feishu-connect.js、feishu-binding.js 和 feishu-sync.js 接入预览、复核、建表、恢复及本地解绑，补齐共享测试夹具。运行对应服务测试。
- [x] 更新 feishu-registration.js 及设置页扫码提示、确认和文件夹链接，用 feishu_registration.test.js 和 feishu_connect.e2e.js、feishu_setup.e2e.js 验证两种配置方式。
- [x] 在 feishu-base.js、feishu-sheet.js 和 live-archive/feishu.js 接入写前授权、指定目录创建与转交复查。用 feishu_sheet.test.js、feishu_base.test.js 及 live_archive 相关测试验证异常不写入和重装续传。
- [x] 核对官方接口、更新文档版本，执行前后端测试、桌面端到端测试、文案和差异检查。运行 npm run build:win，验证两种包和升级清单。
