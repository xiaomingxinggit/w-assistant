# 飞书与钉钉升级实施计划

按仓库 subagent-driven-development 流程分工，使用已登记的工作区。先写失败测试，再实现并复查。

- [x] 钉钉。在 backend/tests/dingtalk* 增加窗口、文档匹配、取消与编译用例。在 backend/native、scripts/build-roster.js、src/collector/dingtalk-download.js 迁入本地 PushCenter 的下载能力。运行定向测试和原生编译。
- [x] 飞书设置。在 backend/tests/feishu_connect.e2e.js 验证扫码、审批、确认、失效、取消、解绑和手动入口。在 renderer/settings.js、index.html 与相关样式接入本地 POST /api/feishu/sync/connect，确保会话互斥与关闭清理。
- [x] 飞书服务。为注册协议、设置迁移、并发、权限、所有者和失败恢复添加隔离测试。在 backend/src/collector/feishu-* 和 storage/settings.js 实现扫码、旧绑定移除和安全建表，挂接到现有本地路由与更新互斥。
- [x] 联调。更新 README、backend/package.json 及依赖清单。运行前后端测试、桌面与飞书、钉钉端到端测试，检查文案和差异。构建两个 Windows 包并验证归档、原生助手和更新清单。
