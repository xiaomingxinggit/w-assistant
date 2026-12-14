# 千川自动采集日志实施计划

对应[设计](../specs/2026-12-14-qianchuan-log-design.md)。沿用 Node.js、Playwright 和现有数据目录，不引入额外依赖。

- [x] 在 `backend/tests/qianchuan_tasks.test.js` 模拟请求无响应、任务暂停、续采与关页。验证顺序、敏感字段过滤、轮换和不可写目录。
- [x] 在 `backend/src/collector/qianchuan-browser/collection-log.js` 实现独立文件，接入 `tasks.js`、`product-report.js` 和 `live.js`。
- [x] 在 `backend/tests/qianchuan_network_log.test.js` 用合成请求验证耗时、错误分类和隐私，在 `network.js` 记录页面请求与回放查询。
- [x] 更新使用说明，运行回归测试，打包并在独立目录验证 Windows x64 诊断包。
