# 业绩汇总钉钉排班实施计划

依据[排班同步设计](../specs/2026-12-18-dingtalk-roster-design.md)，沿用 Node.js、Electron、现有 Excel 解析和 Windows x64 构建。保留原始工作簿，任务记录和日志中不放排班内容。

- [x] 在 `backend/tests/dingtalk_roster.test.js` 覆盖未写完、非目标表、月份及同月修改时间倒退、取消和重复下载。实现 `backend/src/collector/dingtalk-roster.js`，以唯一临时文件衔接精简的 `backend/native/ReadRoster.cs`，校验后替换副本。
- [x] 在 `backend/tests/qianchuan_tasks.test.js` 验证顺序、停止、失败重试、断点恢复与跨站拒绝。在 `qianchuan-browser/tasks.js` 的浏览器连接前执行同步，通过现有受限路由提供已校验原件。
- [x] 在 `backend/tests/dingtalk_roster.e2e.js` 使用隔离 Chrome、模拟钉钉下载和千川数据验证实际按钮、工作表、手动导入及清空。用 `collection.js` 传递排班状态，`performance/workspace.js` 复用现有输入和统计流程。
- [x] 在 `backend` 执行 `npm test`，单独运行浏览器用例，验证 Windows 编译、打包及包内读取，更新使用说明。不给测试进程接入真实联系人或发送能力。

在独立临时目录实测一次钉钉下载，校验原件哈希和本月排班后清理文件。千川使用模拟数据验证三店顺序、手动接续、历史区间和兼职计费更新。
