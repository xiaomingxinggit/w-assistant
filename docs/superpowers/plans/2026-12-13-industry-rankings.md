# 行业榜单实施计划

对应 [设计](../specs/2026-12-13-industry-rankings-design.md)。在当前 Web 服务接入两类榜单，保留已有千川、业绩、设置和直播功能。使用 Node.js 22.13 及以上、已有 playwright-core 和原生浏览器界面。在当前工作区按模块并行开发，不提交已有改动。

## 约束与验收重点

同源控制和浏览器互斥、北京时间跨日、错误首屏和缓存回退、切店或缺页、停止后的迟到数据都要验证。不要访问真实账户或导入外部数据做测试。使用半透明面板与原有配色，提示使用普通空格。

## 1. 罗盘采集

- [x] 在 backend/tests/industry_*.test.js 先测试跨日与周期、分页形状、错误响应、验证等待和模拟浏览器操作。先确认缺少采集实现。
- [x] 在 backend/src/collector/industry/ 下实现 report.js 的 rankTarget({ kind, period }, now)、decodeRankPage 和 collect.js 的 collectRanking({ page, target, signal, progress })。仅接受商品或商家预设。返回 { shop, columns, rows }，每行 { label, values }，补页不改变筛选条件。
- [x] 合成商品与商家数据，确认错误类目被忽略、真实目标优先、缓存回退与 200 名尾页正确。

## 2. 控制与归档

- [x] 在 backend/tests/industry_tasks.test.js 先验证同源限制、互斥、取消、持久化和非法输入。新路由实现前请求应失败。
- [x] 在 backend/src/collector/industry/tasks.js 和 backend/src/storage/industry.js 管理运行状态与 SQLite 历史。在 collector/server.js、qianchuan-browser/routes.js 与 tasks.js 共享本机控制校验和锁，保留千川断点。
- [x] GET /api/industry/collection 返回 { id, state, job, message, reportId }。POST /start 接收 { kind, period }，POST /stop 接收 { id }。GET /api/industry/reports 返回 { reports }，GET /api/industry/reports/{id} 返回预览。归档仅含可见字段，失败不留下部分结果。

## 3. Web 页面

- [x] 在 backend/tests/industry_renderer.test.js 验证切换只更改选择、周期隔离、进度、导出和旧请求迟到的行为。实现前验证失败。
- [x] 在 backend/src/presentation/renderer/ 下增加 industry.js 和 industry.css，index.html 接入 industryTab、industryPanel 和连接设置。商品支持实时，商家默认近7天。显示任务、历史和可横向滚动的榜单。
- [x] 补充 README，运行 node --test frontend/tests/*.test.js backend/tests/*.test.js 并打开本机总控检查各入口与窗口尺寸。用独立临时目录和合成站点验证分页与导出。

## 4. 扩展商品榜选择

- [x] 在 industry_report.test.js 和 industry_tasks.test.js 先验证九榜白名单、旧数据、商家参数、配对和历史导出，再扩展 report.js、tasks.js、routes.js、server.js 的 board 字段。用商品卡榜兼容旧记录。
- [x] 在 industry_renderer.test.js 验证选榜、周期、任务、迟到的响应和历史隔离，修改 index.html、industry.js 和 industry.css。移除重复设置入口，默认选中总榜和实时。
- [x] 依据用户提供的 HAR 核对四个商品榜接口与响应结构。在 collect.js 优先复用当前页面监听到的同榜请求，测试首屏迟到、日期变化及直接重放。其余五榜在 product-table.js 读取可见列表。在 industry_flow.e2e.js 用隔离的 Chrome 验证点击、延迟刷新、翻页及异常分页。
- [x] 在业绩汇总顶部右侧显示「自动采集」。验证两个子页、弹窗入口和任务状态更新。
- [x] 运行行业榜单测试、项目测试和独立 Chrome 流程。更新使用说明并在本机总控核对布局与切换。
