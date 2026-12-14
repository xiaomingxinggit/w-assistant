# 采集页状态显示实施计划

对应[设计](../specs/2026-12-13-collection-status-design.md)。在当前工作区使用已有 Node.js、playwright-core 和单文件油猴脚本。按模块并行，保留用户改动。重点验证导航、断线恢复、验证期间的迟到进度、窄窗口和结束清理。

## 1. 状态卡片和任务页

- [x] 在 backend/tests/collection_status.e2e.js 用隔离 Chrome 和合成站点先验证位置、点击穿透、阶段计数、验证状态、导航、来源限制和移除。
- [x] 在 backend/src/collector/collection-status.js 实现 renderCollectionStatus(status) 和 createCollectionStatus()，仅追踪任务指定的页面。检查快速更新、导航错误和取消清理。

## 2. 自动化

- [x] 在 backend/tests/ 下先验证千川和行业任务的进度传递、验证、弹窗和重连。
- [x] 在 backend/src/collector/ 的 qianchuan-browser/tasks.js、live.js 和 industry/tasks.js 追踪各采集标签页，复用过滤后的进度和任务名称。保持原有任务状态、暂停及归档逻辑。
- [x] 在 industry/product-table.js 读取表格总条数，用 industry_flow.e2e.js 核对五种表格榜的首页和末页计数。

## 3. 油猴及回归

- [x] 用 frontend/tests 下的千川及罗盘夹具先验证开始、收起面板、跨页签、停止和切换房间。在 frontend/src/douyin_sentinel.user.js 显示对应采集状态，保持独立安装。
- [x] 验证 1440 和 1024 像素宽时默认面板不遮挡状态卡，油猴空闲时不移除自动化进度。
- [x] 更新 README，运行 `node --test frontend/tests/*.test.js backend/tests/*.test.js` 及 `node --test backend/tests/*.e2e.js`，核对 Chrome 实际渲染。
