# 千川油猴数据接收兼容实施计划

按[接收设计](../specs/2026-12-13-qianchuan-script-sync-design.md)在现有 Node.js 服务和 Web、Electron 共用的总控中实现。使用临时归档、模拟油猴上传和独立 Chrome 验证，不发起真实采集。

## 1. 接收与通知

- [x] 在 `backend/tests/qianchuan_script_sync.test.js` 覆盖未启用浏览器采集、合并写入、过期数据、重复明细和跨域订阅。先运行测试复现缺少通知。
- [x] 在 `backend/src/collector/qianchuan.js` 仅对已保存的归档通知 `server.js`，通过同源总控的实时连接发送类型和必要的归档日。保留既有接口回执。

## 2. 总控刷新

- [x] 在 `backend/tests/qianchuan_script_sync.e2e.js` 验证停留在商品和业绩页直接收到上报，且手选文件保留。先验证旧实现缺少刷新。
- [x] 在 `backend/src/presentation/renderer/index.html` 将通知接入既有归档事件。同步更新 README，运行接收、渲染和脚本回归测试。
