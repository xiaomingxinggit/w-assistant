# 千川素材人群分布实施计划

目标与方案见 [人群分布设计](../specs/2026-12-15-qianchuan-audience-design.md)。使用现有原生 JavaScript、Node 测试和 Chrome 离线测试，归档字段与日期口径保持兼容。

## 1. 双端默认完整采集

- [x] 在 `backend/tests/qianchuan_browser_renderer.test.js` 和 `frontend/tests/qianchuan_collection.test.js` 先验证新任务及重置后的 `audienceScope` 为 `full`，手选和恢复 `groups` 保持有效。
- [x] 修改 `backend/src/presentation/renderer/collection.js`、`index.html` 和 `frontend/src/douyin_sentinel.user.js`，在原有五维三指标请求中兼容数字分类和分页。用 `backend/tests/qianchuan_products.test.js` 及脚本测试验证首包完整时无额外请求，短页续取、重复页拒绝和零值保留。

## 2. 逐日采集和失败重试

- [x] 两套采集器先测试五维逐日报告、单日复用、仅分组模式、素材分页失败降并发整日重试和诊断，再实现。

## 3. 近三天人群对比

- [x] 在 `backend/tests/renderer_contract.test.js` 验证日期、账户和指标隔离、分类对齐、分母和缺失状态。
- [x] 通过临时总控服务和合成归档验证直接进入人群时不创建详情卡片、两个标签的来回切换、五个维度、指标、地域翻页和旧档。
- [x] 拆分详情渲染，按需构建当前标签。人群图表使用现有的单日归档、日期窗口和分组柱状图，复用一组筛选控件。

## 4. 验证

- [x] 在根目录运行 `node --test frontend/tests/*.test.js backend/tests/*.test.js` 和相关 Chrome 离线测试，复核明暗主题、窄窗口与长地域列表，更新 README。
