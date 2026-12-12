# 千川 Web 采集 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal**  在本机总控配置 Playwright 扩展，主动采集三店商品与直播业绩。

**Architecture**  Web 入口启用同源本机 API。一个任务管理器用扩展打开专用页，核对店铺后交给报表模块。每个模块仅返回业务数据，由服务复用现有校验与归档。通过模拟依赖测试，不触碰实际投放。

**Tech Stack**  Node.js 22、CommonJS、playwright-core、Windows DPAPI、原生 JS 和 node:test。

**Spec**  [已确认设计](../specs/2026-12-12-qianchuan-playwright-design.md)

## Global Constraints

- 仅 Web，沿用本项目 checkout。无需提交、发版、打包或下载浏览器。保留原油猴和罗盘。
- 以下模块相对 `backend/src/collector/qianchuan-browser/`，测试相对 `backend/tests/`。命令在项目根目录执行。
- 只访问本机 Chrome 和千川固定报表。禁止记录凭据、原始请求、连接异常文本和浏览器网址。普通空格分隔文案。
- 报表函数统一接收 `{page,shop,account,keyword,job,signal,verify,progress}`。page 为新建 Playwright Page，已切到该店。account 为千川 ID 字符串，keyword 为抖音号。job 为经校验的任务参数。每次查询前后 await verify(page)，progress(message) 只接受无敏感内容的进度。报表自行在导航前注册监听，结束后释放。可提示的错误使用 `new ReportError(message)`。

## Review Focus

1. 手动配对选中的已有标签页不能被导航或关闭。
2. 原生请求来自前一家店或上一轮搜索时必须忽略。
3. 零消耗、空数据和缺页必须区分。
4. 清空、取消或重启后原任务不能迟到回填。
5. 替换密钥失败或切换设置页时不能暴露输入值。

### Task 1  扩展、设置与报表请求

- [ ] 在 `qianchuan_connection.test.js` 建立模拟连接及临时目录。断言 `assert.equal(view.hasToken,true)`、`assert.equal(existing.closed,false)`，拒绝任意源和重复账号。运行 `node --test backend/tests/qianchuan_connection.test.js` 应因缺模块失败。
- [ ] 在 backend 安装固定版本 playwright-core。复用 `storage/settings.js` 的 DPAPI 和目录。实现 `connection.js` 的 BrowserSettings 和 connect，返回可释放的会话。新增 `shop.js` 负责已知店铺、切店、验证及恢复。
- [ ] `network.js` 导出 ReportError、origin、paths（与原脚本同名的 material/plans/planOptional/summary）、`observe(page,account)`。返回 `{records,dispose}`，records 按发出顺序追加 `{path,url,account,body,sequence,status,response,done,replay}`，done 是在响应完成时兑现的 Promise，replay(bodyObject, reqFrom?) 返回 Promise<{status,response}>。只允许千川原生查询的同源路径，超时 20 秒。复跑以上测试应全通过。

### Task 2  商品采集

- [ ] 在 `qianchuan_products.test.js` 用原脚本夹具验证跨账号、分页和日趋势。断言 `assert.equal(rows.length,101)`、`assert.equal(top.length,50)`，缺页应拒绝。先运行 `node --test backend/tests/qianchuan_products.test.js` 确认失败。
- [ ] 在 `materials.js` 实现 `collectMaterials(ctx) -> Promise<{materials,associations}>`，在 `plans.js` 实现 `collectProducts(ctx) -> Promise<{products}>`。返回值各键均为归档 data 对象。沿用原脚本的页面地址、筛选、账户和会话核对、并发、探测、人群与关联明细规则。复跑商品测试应全通过。

### Task 3  小时业绩

- [ ] 在 `qianchuan_hourly.test.js` 验证唯一计划、重复小时、不同计划的延迟响应、3 秒触发和 5xx 重试。断言 `assert.equal(maxActive,2)`、`assert.equal(rows[0].time,'00:00:00')`。先运行 `node --test backend/tests/qianchuan_hourly.test.js` 确认失败。
- [ ] 在 `live.js` 实现 `collectPerformance(ctx) -> Promise<{performance:{startDate,endDate,rows}}>`，从乘方列表进入直播详情。校验时使用女鞋 -6 店名，归档用原店名。复跑小时测试应全通过。

### Task 4  总控服务

- [ ] 在 `qianchuan_tasks.test.js` 断言跨源和任意参数分别返回 403、400，并发操作返回 409，清空后 `assert.equal(store.list().length,0)`，重启仅能手工恢复。运行 `node --test backend/tests/qianchuan_tasks.test.js` 确认失败。
- [ ] `tasks.js` 串行执行三店，支持停止、失败暂停、分项保存和恢复。由 `../qianchuan.js` 导出两个解析器，清空时取消商品任务。由 `../server.js` 在跨域处理前调用 `routes.js`，在 `../../index.js` 启用并处理退出。复跑任务测试应全通过。
- [ ] API 约定如下。设置 GET/PATCH `/api/settings/playwright` 返回 `{profile,hasToken}`，PATCH 接受 profile（Default 或 Profile N）、可选 token 或 clearToken:true。POST `/api/settings/playwright/test` 接受 {} 返回 {ok:true}。GET `/api/qianchuan/collection` 以及 POST 同路径下 /start、/stop、/resume 返回 `{id,state,job,shop,shopIndex,total,message,revision}`。状态 idle/running/stopping/paused/completed/stopped，索引从 0 开始，revision 在每次保存后变化。start 接受 `{type:'products',date,startDate,endDate,concurrency,audienceScope:'groups'|'full'}` 或 `{type:'performance',startDate,endDate}`，其余操作接受 {id}。错误返回 {error}。未启用时 404。

### Task 5  Web 操作与验证

- [ ] 在 `qianchuan_browser_renderer.test.js` 添加脚本和 DOM 测试，验证默认区间、切回原设置、密钥清除、停用或失败状态和完成刷新。运行 `node --test backend/tests/qianchuan_browser_renderer.test.js` 确认失败。
- [ ] 在 `backend/src/presentation/renderer/` 的 index.html、settings.js、settings.css、performance/view.html 和 performance/workspace.js 接入新 `collection.js`，按任务 4 的 API 实现连接设置与两处入口。保留导出。复跑界面及飞书测试应全通过。
- [ ] 更新 README，根目录运行 `node --test frontend/tests/*.test.js backend/tests/*.test.js` 和 `git diff --check`，检查无失败。启动 `node backend/src/index.js`，验证实际 Web 页面、本机已配置状态和扩展通信。区分模拟检查和真实数据，记录环境限制。
