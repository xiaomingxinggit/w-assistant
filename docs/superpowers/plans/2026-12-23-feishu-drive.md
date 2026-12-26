# 飞书个人云盘实施计划

依据[扫码连接个人云盘设计](../specs/2026-12-23-feishu-drive-design.md)，在 backend 下先做失败测试，再逐项实现。

- [x] 验证并接入 feishu-registration.js 设备授权、settings.js 加密存储和并发刷新。
- [x] 在 feishu-connect.js、feishu-setup.js、feishu-workspace.js 中实现个人身份核对、查找和确认，验证新建、复用和原绑定恢复。
- [x] 接入排班、原版电子表格及直播大屏的个人身份读写，测试字段、原件和所有者冲突。
- [x] 通过 feishu_connect.e2e.js 验证设置页扫码和文件夹入口，更新 README，运行 npm test、飞书端到端测试及差异检查。
