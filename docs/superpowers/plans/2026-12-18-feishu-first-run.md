# 飞书首次初始化实施计划

> 按仓库 executing-plans 流程执行，每项先验证失败，再实现和复验。用户已批准在测试通过后提交、推送并正式发布。

**目标** 让每位收件人用自己的应用和个人账号初始化独立表格。

**结构** 在本机同步服务增加只读核对和明确确认两个步骤，复用现有飞书请求、权限转交和排班下载。设置页只传一次性确认凭据，云端标识由后台核对并绑定。

**技术** Node.js、Electron、原生 DOM、node:test、Playwright 和 Windows DPAPI。

**设计** [新电脑的飞书同步](../specs/2026-12-18-feishu-first-run-design.md)

## Global Constraints

仅本机同源操作。只在用户确认后建表。沿用同一钉钉文件、现有三店及两种主动入口。测试只使用模拟写入，保留旧绑定，分发文件不含用户配置或真实业务数据。界面使用普通空格。

## Review Focus

- 预览后所有者或应用变化，确认必须失败。
- 同一资料目录双窗口同时操作，最多创建一份表。
- 建表返回结果不确定或转交中断，安全恢复或明确暂停。
- 两个用户和原有绑定相互隔离，普通链接仍只作为普通链接。
- 当天改班后重新下载，按新原件更新，重试不重复下载。

### Task 1 后台建表与绑定

涉及 `backend/src/collector/feishu-setup.js`、`feishu-sync.js`、`feishu-base.js`、`qianchuan-browser/routes.js` 与 `backend/src/storage/settings.js`。

- [x] 在 `backend/tests/feishu_setup.test.js` 和专用模拟接口中验证核对无写入、错误接收人拒绝、双窗口、转交失败续传、11 个字段和独立目录。断言 `assert.equal(api.created, 1)`、`assert.equal(binding.ownerId, ownerId)`。
- [x] 在 backend 运行 `node --test tests/feishu_setup.test.js`，确认新入口未实现时失败。
- [x] 接入同源 POST `/api/feishu/sync/setup`。空对象仅核对，返回应用名、所有者和短期确认凭据。确认只接收 `{ ticket }`，重新核实应用所有者，锁定设置及同步，持久化建表进度并复用。确认完成时只添加专用链接并绑定接收人。
- [x] 重跑上面测试及现有飞书和直播大屏测试，确认全部通过。

### Task 2 新用户界面与完整流程

涉及 `backend/src/presentation/renderer/index.html`、`settings.js`、`settings.css`、`feishu-sync.js` 和 `backend/tests/feishu_setup.e2e.js`。

- [x] 编写真实设置界面用例，检查 `assert.equal(api.created, 0)` 后再确认。验证取消、编辑失效、窄屏、重开后链接、首轮与同日第二轮改班。
- [x] 在 backend 运行 `node --test tests/feishu_setup.e2e.js`，确认缺失初始化入口时失败。
- [x] 增加「初始化同步」「确认创建」「取消」。仅允许已保存的凭证发起请求，成功后重新读取设置。已有绑定沿用原流程。
- [x] 重跑页面与业绩采集测试，确认重新同步能看到新班次，旧用户和未绑定用户均不受影响。

### Task 3 交付

- [x] 补充根目录及 backend 的 README，更新 backend 的 package.json 和 package-lock.json 至 1.7.0。打包测试 `backend/tests/desktop_package.e2e.js` 核实空白用户可加载新入口。
- [x] 在 backend 运行 `npm test`、前端测试、Chrome 端到端测试、`npm run build:win` 和打包测试。检查源码及便携包无真实账号或配置，校验清单与 EXE 一致。
- [ ] 在仓库根目录检查变更、提交并推送 main 和 v1.7.0。GitHub 草稿的两个附件回读核验后公开。使用 v1.6.0 更新逻辑下载并核对 SHA-256，保持本机程序不变。
