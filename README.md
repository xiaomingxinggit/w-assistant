# w-assistant（抖音直播与千川数据助手）

w-assistant 的桌面版和本机 Web 版都能通过 Playwright 扩展连接已登录的 Chrome，采集巨量千川数据和抖音电商罗盘行业榜单。总控通过油猴脚本监控多个直播间，并按日期和店铺归档千川素材、乘方计划和直播业绩。

---

## 总体架构与数据流向

```text
电商罗盘大屏 → 罗盘哨兵采集多个直播间 → 本地总控 → 实时指标、商品数据、CSV 导出
桌面或 Web 总控 → Playwright 扩展 → 宿主机 Chrome 的千川页面 → 按日期和店铺归档
桌面或 Web 总控 → Playwright 扩展 → 电商罗盘商品卡 → 女鞋行业榜单、历史预览与导出
```

---

## 目录结构

```text
w-assistant/
├── frontend/                       # 罗盘与千川油猴脚本
│   ├── src/
│   │   ├── douyin_sentinel.user.js # 油猴脚本主代码（含拦截器、解析器与 HUD）
│   │   └── parser.js               # 核心协议解析与数据清洗模块
│   ├── tests/                      # 单元测试与真实 HAR 回放测试
│   └── README.md                   # 哨兵安装与配置指南
│
├── backend/                        # Windows 本地总控（Node.js + Electron）
│   ├── src/
│   │   ├── collector/              # 数据采集接收服务 (HTTP / SSE)
│   │   ├── calculator/             # 多房间计算与指标聚合引擎
│   │   ├── storage/                # 本地存储与报表导出
│   │   ├── presentation/           # Electron 桌面窗口与弹性作战大屏 UI
│   │   └── index.js                # 独立服务启动入口
│   ├── tests/                      # 后端单元测试与集成测试
│   ├── package.json                # 依赖与打包配置 (electron-builder)
│   └── README.md                   # 后端运行与打包指南
│
├── compass.jinritemai.com-*.har    # 本地罗盘回放数据（可选）
└── README.md                       # 项目主文档
```

---

## 前置环境要求

- Node.js 22.13 或更高版本，用于本地开发、测试和 SQLite 归档
- 自动采集需要在日常使用的 Google Chrome 配置中安装 [Playwright 扩展](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm)，登录抖店并确认有对应的千川或电商罗盘榜单权限
- 罗盘监控和旧版千川脚本需要 Chrome 或 Edge 上的 [Tampermonkey（油猴）](https://www.tampermonkey.net/)

---

## 快速上手与运行

### 1. 启动本地总控

Windows 便携版直接打开 EXE 即可。使用独立 Web 版时，在项目根目录安装运行依赖并启动服务。两种方式均使用现有 Chrome，无需下载 Playwright 浏览器。

```powershell
npm ci --prefix backend --omit=dev
node backend/src/index.js
```

启动后访问 [本地总控](http://127.0.0.1:28888)。桌面版和 Web 版共用连接设置，采集服务仅在本机回环地址启用。Web 归档位于 `backend/data/`，桌面版归档位于 `%APPDATA%\w-assistant\data`。两者默认端口相同，请分开运行。

### 2. 连接千川

1. 确认 Chrome 已安装 Playwright 扩展。首次连接使用 `Default`，之前保存过其他 Chrome 配置的用户会沿用原配置。
2. 打开「系统设置 → 连接设置」。需要自动配对时，粘贴扩展提供的 Token 或完整的 `PLAYWRIGHT_MCP_EXTENSION_TOKEN=` 配置行，保存后点击「测试连接」。未配置 Token 时在 Chrome 中手动确认。测试连接只检查插件通信。
3. 在「乘方商品」点击「自动采集」，默认打开「商品统计」。归档日为北京时间当天，采集区间为截至归档日的近 3 天，默认仅八大人群、并发数 10。点击「一键采集三店」后，服务依次采集推商品素材、关联商品和乘方计划。可导出所选归档日的 JSON。
4. 在「业绩汇总」选择「汇总全直播间」或「汇总分直播间」，点击右侧的「自动采集」，默认打开「直播业绩」。按月或自选 1 至 32 天抓取直播小时明细。当月截至今天，历史月份包含次月 1 日。可按店铺导出 CSV。切到同一行的「兼职计费」可沿用排班表，也可单独上传。

任务从抖店首页顶部的「巨量千川」进入当前店铺。请保留任务打开的抖店和千川标签页，在 Chrome 中完成登录。为保持扩展连接，采集临时页会阻止 iframe 打开 `bytedance://dispatch_message/`。不修改 Chrome 的全局协议设置。

抖店、千川、直播计划详情和罗盘榜单的采集标签页会显示当前步骤。状态卡右上角距页面右边 387 像素、顶部 210 像素，窗口较小时自动避开边缘。进度条按当前阶段的实际数量计算。状态卡不拦截点击，任务结束后自动移除。

千川和行业榜单自动采集时，Chrome 任务页四周的蓝光每 4.4 秒明暗循环一次。带紫色光晕的黑色指针会移向正在操作的控件，等待验证时保持可见。它不会移动系统鼠标或拦截点击。开启系统的「减少动态效果」后，蓝光常亮，指针直接定位。

采集专用标签页会直接移除已识别的通知及其遮罩，例如千川的低效计划清理通知和抖店的商品信息不一致通知。程序不会点击「去删除」等通知按钮。登录、验证、表单和操作确认框保留。

千川和行业榜单采集遇到滑块验证码时，总控顶部会持续提醒，浏览器标签页标题会标记「【待验证】」。请在 Chrome 的采集页面手动完成验证，系统核对店铺后会自动继续。等待验证不限时，也可点击「停止采集」结束任务。

若测试连接成功，但千川页面加载几秒后消失或采集暂停，参见[千川标签页断连排查记录](docs/troubleshooting/qianchuan-playwright-disconnect.md)。

关闭采集弹窗不影响任务。任务暂停或服务重启后可点击「继续」从已完成的阶段恢复。「停止」丢弃本次任务暂存，已写入的归档保留。采集时无需点击千川油猴，也不要同时启动旧版千川任务。

自动配对 Token 仅用当前 Windows 用户的 DPAPI 加密保存在 `%APPDATA%\w-assistant\settings\playwright-token.dpapi`。可在连接设置替换或清除后保存。切换 Windows 用户请重新配对。请勿把 Token 发给他人或写入项目文件。

千川自动采集暂停时，可在出问题的电脑上按 `Win + R`，输入 `%APPDATA%\w-assistant\data\logs`，用记事本打开 `qianchuan.log`。Web 版日志位于 `backend/data/logs/`。[如何查看失败原因](backend/README.md#千川自动采集日志)

### 3. 采集行业榜单

1. 行业榜单和千川共用连接设置。首次使用请按上方「连接千川」的前两步完成连接。请先在 Chrome 登录 chikoku 官方、鞋类或女鞋旗舰店之一，确认可以访问电商罗盘「商品卡」下的榜单。
2. 打开 [行业榜单](http://127.0.0.1:28888/#industry)，选择榜单和周期，点击「开始采集」。每次使用当前店铺采集一张「鞋靴箱包 / 鞋靴 / 女鞋」三级类目榜单，最多 200 名。商品榜单默认「总榜」和「实时」，各榜分别记住上次选择的周期。商家总榜的经营载体固定为「不限」，默认近 7 天。实时取北京时间当天，近 1、7、30 天以各榜已发布的最新日期为准。采集前显示预计区间，采集结果、历史和导出均使用实际统计日期。
3. 采集过程中保留任务标签页。如需验证，在 Chrome 完成后会自动继续。千川和榜单共用连接，同一时间只能运行一个采集任务。切换总控页面不会停止采集。点击「停止采集」会丢弃本次未完成的数据。
4. 成功后在「采集记录」选择历史批次，横向滚动查看全部列，或导出 CSV、JSON。每张榜单分别保留历史，旧版商品记录归入「商品卡榜」，旧版商家记录标为「商品卡」。中途切店、缺页、排名不连续或重复编号时不会写入不完整榜单。

未监听到可用的榜单请求时，程序会点击其他周期触发加载，获取请求后按原选周期采集。已有请求时，临时加载失败只重试当前页。每页首次尝试后最多重试 3 次，可随时停止。

总榜、搜索榜、直播榜和商品卡榜各有独立接口。页面已发出同榜请求时，采集程序复用当前登录页的请求参数获取指定周期与后续页。达人带货榜、短视频榜、实时爆品挖掘榜、退后购买榜和同行低退榜按页面可见表格翻页采集，保留页面显示的字段。实时爆品挖掘榜仅提供实时选项。

### 4. 启动现有桌面版

桌面模式从项目根目录进入 `backend`，安装依赖后启动 Electron。

```powershell
cd backend
npm install
npm start
```

### 5. 安装与更新油猴脚本

- 在线安装使用 GitHub `main` 分支的已发布脚本。打开链接后在 Tampermonkey 中确认安装。[安装已发布版本](https://raw.githubusercontent.com/xiaomingxinggit/w-assistant/main/frontend/src/douyin_sentinel.user.js)
- 本地导入使用当前项目中的脚本。将文件内容完整复制到 Tampermonkey 的「添加新脚本」编辑器并保存。[本地脚本](frontend/src/douyin_sentinel.user.js)
- 发布版本递增 `@version` 后，Tampermonkey 会按设置检查更新，也可以从管理面板手动检查。

### 6. 罗盘监控和旧版千川操作

千川油猴可独立向本机 Web 或桌面总控上传数据，无需配置 Playwright。保持总控运行，脚本的总控地址默认是 `http://127.0.0.1:28888`。上传成功后，已打开的「乘方商品」或「业绩汇总」会自动更新，手选的小时明细优先保留。

- **直播罗盘** 打开带有有效 `live_room_id` 的电商罗盘大屏，展开「罗盘哨兵」，点击「开始采集」。可以单独点击「开始商品采集」启用商品列表采集。
- **千川商品统计** 在「w-小助手 千川」的「商品统计」点击「一键采集三店」。推商品素材和乘方计划共用日期区间，默认采集截至归档日期的近 3 天。可点击「近3天」恢复默认区间，也可手动调整起止日期。采集完成后，可在总控按归档日期和店铺查看数据。
- **千川直播业绩** 在油猴「直播业绩」选择月份并启动抓取。每家店的小时明细会自动同步到本机后台，也可在「文件暂存与结果」点击「同步到后台」补传。打开总控「业绩汇总」，最新统计区间的店铺明细会自动带入，选择排班表即可生成业绩表。[油猴脚本指南](frontend/README.md#5-直播业绩)

桌面端和本机网页版也可以主动指挥油猴采集。安装 v1.21.0 或更高版本的油猴脚本，刷新已登录的罗盘大屏或千川页面，再打开总控右上角的「脚本控制」。选择目标页面和操作后发送，即可看到该页面的执行回执。启动千川任务时沿用目标页面当前的日期配置。从 v1.22.0 起，收起油猴面板后仍可在页面上查看罗盘采集和回传条数或千川采集进度。

### 7. 飞书设置

点击总控右上角的「系统设置」，也可按 `Ctrl+,` 打开。在「飞书」中填写一次自建应用的 App ID 和 App Secret，再到「文档与多维表格」粘贴资源链接。点击「添加链接」可继续添加其他文档或表格。每个链接都有独立的 App Token 和 Table ID，粘贴多维表格直链时会自动带入，也可在该项的高级设置中修改。

填齐应用凭证和多维表格链接后，总控会自动测试该表的读取权限。点击相应链接的「测试连接」可立即重试。添加、修改或移除链接后点击「保存」，下次打开时会按原顺序显示。升级前保存的链接会出现在第一项，已有密钥可继续使用。

App ID 和 App Secret 可在飞书开放平台的「凭证与基础信息」中找到。已保存的密钥支持更换或清除。[飞书应用凭证说明](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token?lang=zh-CN)

### 8. 运行自动化测试

在项目根目录执行。

```powershell
node --test frontend/tests/*.test.js backend/tests/*.test.js
```

已安装 Google Chrome 时，可另行验证采集页的状态卡、指针和蓝光，以及千川油猴数据同步、行业榜单采集和通知遮罩处理。测试启动独立的无头 Chrome，使用模拟数据，无需登录或安装扩展。

```powershell
node --test backend/tests/collection_status.e2e.js backend/tests/qianchuan_script_sync.e2e.js backend/tests/qianchuan_log.e2e.js backend/tests/industry_flow.e2e.js backend/tests/notice_overlays.e2e.js
node --test backend/tests/automation_pointer.e2e.js
```

更多配置、测试和 Windows 打包说明见[油猴脚本指南](frontend/README.md)与[本地总控指南](backend/README.md)。
