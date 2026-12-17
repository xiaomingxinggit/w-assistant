# 指定店铺实施计划

[功能说明](../specs/2026-12-17-live-shops-design.md)

1. 用 `live_monitor.test.js` 验证旧设置、店铺冲突与发现时的校验。在 `collector/live-monitor.js` 和 `commands.js` 保存目标并传给本次启动的脚本。
2. 用 `live_shop_settings.e2e.js` 验证选择、保存、重开、切换回手动房间。修改总控 `index.html` 与 `live-monitor.js`、`live-monitor.css`。
3. 在 `live_overview.e2e.js` 复现罗盘切换，在 `douyin_sentinel.user.js` 实现店名确认及有限重试。使用 `live_tabs.e2e.js` 验证正确房间的两路数据。
4. 更新使用说明，运行前后端测试，按用户选择在本机验证三家店的分配与接入。
