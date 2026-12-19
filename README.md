# w-assistant（抖音直播与千川数据助手）

w-assistant 的桌面版和本机 Web 版都能通过 Playwright 扩展连接已登录的 Chrome，采集巨量千川数据和抖音电商罗盘行业榜单。直播监控由 Playwright 管理三个独立的 Chrome 窗口，并按日期和店铺归档千川素材、乘方计划和直播业绩。

---

## 总体架构与数据流向

```text
三个专用 Chrome → 每店直播页和商品页 → Playwright 监听响应 → 本地总控 → 实时指标、商品数据、CSV 导出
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
│   │   └── parser.js               # 复用后端的罗盘数据解析器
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
- 千川和行业榜单自动采集需要在日常使用的 Google Chrome 配置中安装 [Playwright 扩展](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm)，登录抖店并确认有对应的千川或电商罗盘榜单权限
- 直播监控使用 Windows 版 Google Chrome，无需安装油猴或 Playwright 扩展。每家店首次使用需在自己的专用窗口完成登录。
- Windows 版「业绩汇总」自动同步排班需要已登录的电脑版钉钉、简体中文 OCR 和《全新直播间排班表.xlsx》的下载权限。同步期间请保持桌面解锁、钉钉在前台，暂时不要操作鼠标和键盘。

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
3. 在「乘方商品」点击「自动采集」，直接启动三店商品统计，依次采集推商品素材、关联商品和乘方计划。默认归档日为北京时间当天，采集截至当天的近 3 天，仅八大人群，并发数 10。
4. 在「业绩汇总」选择「汇总全直播间」或「汇总分直播间」，点击「自动采集」。Windows 桌面版和本机 Web 版会先在钉钉搜索、刷新并下载《全新直播间排班表.xlsx》，校验后自动带入排班表，再采集三店从北京时间本月 1 日至今天的千川直播小时明细。「兼职计费」可沿用排班表，也可单独上传。

如果钉钉同步失败，任务会暂停并保留上次的本地副本。可在「排班表」处选择或拖入 Excel，选择含采集区间内主播班次的工作表，再点「继续」直接采集千川。手动文件仅用于当前窗口，不覆盖本地副本。未上传新表时，点「继续」重试钉钉。千川采集中途暂停后，继续时会沿用已完成的排班步骤。

点击「自动采集」右侧的箭头可在当前页面展开选项。商品统计可调整归档日、采集区间、人群范围和并发数，或导出归档 JSON。直播业绩可按月或自选 1 至 32 天，历史月份包含次月 1 日，可按店铺导出 CSV。保持选项展开时点击「自动采集」使用当前参数，收起后恢复默认值。

任务从抖店首页顶部的「巨量千川」进入当前店铺。请保留任务打开的抖店和千川标签页，在 Chrome 中完成登录。为保持扩展连接，采集临时页会阻止 iframe 打开 `bytedance://dispatch_message/`。不修改 Chrome 的全局协议设置。

抖店、千川、直播计划详情和罗盘榜单的采集标签页会显示当前步骤。状态卡右上角距页面右边 387 像素、顶部 210 像素，窗口较小时自动避开边缘。进度条按当前阶段的实际数量计算。状态卡不拦截点击，任务结束后自动移除。

千川和行业榜单自动采集时，Chrome 任务页四周的蓝光每 4.4 秒明暗循环一次。带紫色光晕的黑色指针会移向正在操作的控件，等待验证时保持可见。它不会移动系统鼠标或拦截点击。开启系统的「减少动态效果」后，蓝光常亮，指针直接定位。

采集专用标签页会直接移除已识别的通知及其遮罩，例如千川的低效计划清理通知和抖店的商品信息不一致通知。程序不会点击「去删除」等通知按钮。登录、验证、表单和操作确认框保留。

千川和行业榜单采集遇到滑块验证码时，总控顶部会持续提醒，浏览器标签页标题会标记「【待验证】」。请在 Chrome 的采集页面手动完成验证，系统核对店铺后会自动继续。等待验证不限时，也可点击「停止采集」结束任务。

若测试连接成功，但千川页面加载几秒后消失或采集暂停，参见[千川标签页断连排查记录](docs/troubleshooting/qianchuan-playwright-disconnect.md)。

切换总控页面不影响任务。任务暂停或服务重启后，可在「乘方商品」或「业绩汇总」的进度栏点击「继续」从已完成的阶段恢复。「停止采集」丢弃本次任务暂存，已写入的归档保留。采集时无需点击千川油猴，也不要同时启动旧版千川任务。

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

### 5. 三店直播监控

1. 打开「直播监控 → 监控设置」，确认 Chrome 01、02、03 对应的店铺。已有设置会自动保留。首次使用默认分别对应官方旗舰店、鞋类旗舰店、女鞋旗舰店。
2. 点击「初始化三店」。按窗口标题在三个独立的 Chrome 中登录抖店并完成页面验证。总控进入罗盘，核对或切换到指定店铺。每家店确认成功后显示「已初始化」。
3. 点击「一键启动」。总控在[罗盘直播概览](https://compass.jinritemai.com/shop/live-overview)查找本店的在播场次，未开播时等待。每家在播店铺默认使用两个标签，直播页配置八项指标，商品页配置六项指标并按累计用户支付金额倒序排列。两个页面都收到符合预设的数据后显示「已接入」。
4. 再次启动会复用已连接的窗口。单店故障可单独重试。点击「全部关闭」只关闭这些专用窗口，保留各店登录资料。下次直接点击「一键启动」，登录过期时在对应窗口重新验证。
5. 在「监控设置」可按需开启「随总控启动」、关闭「自动采集商品」，或指定大屏链接和房间号。变更目标会停止对应的监控，保存后重新启动即可。

「直播现场」每家店一行，分开展示画面、最近 50 条实时弹幕和主播话术。点击扬声器可单独听一路，点击放大查看单店，按 Esc 返回。弹幕和话术各自滚动。向上翻阅时暂停跟随，点「回到最新」恢复。

预览需要本场罗盘「打开直播」权限及浏览器的 WebRTC 支持。画面断开会自动重试，也可点「重试」。收起或切到其他功能会释放预览连接，指标、弹幕和已开启的转录继续运行。评论以罗盘返回的内容为准，时间缺失时显示本机接收时间。

登录资料由 Chrome 保存在 `%LOCALAPPDATA%\w-assistant\live-chrome` 下的各店专用目录里。请勿将资料目录上传或复制到其他店铺。旧版脚本打开的大屏无法写入新版总控。

#### 实时转录与复盘

1. 首次使用，在「直播现场」点「下载模型」。约 227 MiB，校验通过后当前 Windows 用户可离线识别。无法直接下载时，参见[手动安装方法](backend/README.md#语音模型与转录)。
2. 店铺已接入且罗盘播放器有音轨时，点击对应的「开始转录」。也可点「全部转录」同时开启当前已接入的店铺，最多三路。稍后开播的店铺需另行开启。静音预览不影响转录。
3. 「主播话术」以简体中文流式显示。蓝色文字是当前草稿，可能随语音修订。识别完成后按段保存。可单店停止或点「全部停止」，关闭该店监控也会结束本次转录。
4. 打开「转录记录」，按店铺和开始时间选择场次，搜索话术或导出整场已保存的 TXT。时间为北京时间，标注语音段落的开始时间。

请仅转录获授权的直播。识别在本机完成，读取对应直播间的整条音轨，不调用麦克风，不保存音频。背景音乐、多人说话和口音会影响识别结果。重启后可查历史，新转录需手动开启。

### 6. 旧版千川采集（可选）

千川油猴可独立向本机 Web 或桌面总控上传数据，无需配置 Playwright。保持总控运行，脚本的总控地址默认是 `http://127.0.0.1:28888`。上传成功后，已打开的「乘方商品」或「业绩汇总」会自动更新，手选的小时明细优先保留。

- **千川商品统计** 在「w-小助手 千川」的「商品统计」点击「一键采集三店」。推商品素材和乘方计划共用日期区间，默认采集截至归档日期的近 3 天。可点击「近3天」恢复默认区间，也可手动调整起止日期。采集完成后，可在总控按归档日期和店铺查看数据。
- **千川直播业绩** 在油猴「直播业绩」选择月份并启动抓取。每家店的小时明细会自动同步到本机后台，也可在「文件暂存与结果」点击「同步到后台」补传。打开总控「业绩汇总」，最新统计区间的店铺明细会自动带入，选择排班表即可生成业绩表。[油猴脚本指南](frontend/README.md#5-直播业绩)

保留旧版千川脚本的用户可从「千川脚本」为已连接的千川页面发送操作。直播监控与此功能独立。

### 7. 飞书同步与设置

#### 新电脑首次使用

只需把 [Windows x64 便携版](https://github.com/xiaomingxinggit/w-assistant/releases/latest) 发给同事。每个人用自己的 Windows 用户、钉钉账号和飞书自建应用，不要复制他人的设置目录、排班副本或 Chrome 登录资料。已显示「已绑定」的用户可直接继续同步。

1. 登录电脑版钉钉，确认能搜索并下载《全新直播间排班表.xlsx》。Windows 需要简体中文 OCR。自动下载期间保持桌面解锁，暂时不要操作鼠标键盘。
2. 在[飞书开放平台](https://open.feishu.cn/app)准备本人为所有者的企业自建应用，开通下表所需的应用身份权限并发布生效。如需审批，请联系本企业管理员。不要把 App Secret 发给其他人。
3. 打开「系统设置 → 飞书」，输入自己的 App ID 和 App Secret，点「保存」，再点「初始化同步」。核对应用名和所有者 Open ID。确认是自己的应用后点「确认创建」。软件会创建「直播间排班表」多维表格并转交给该所有者，应用保留编辑权限。无需手动建列或粘贴链接。
4. 打开「飞书同步 → 排班表」，点「立即同步」。首次成功同步会生成同名的原版电子表格。当天改班后再点一次即可获取新版。首次同步某店的直播大屏时才会为该店建表，需要在本机专用 Chrome 登录对应店铺。

| 用途 | 可用权限组合 |
| --- | --- |
| [核对应用所有者](https://open.feishu.cn/document/server-docs/application-v6/application/get) | `application:application:self_manage` |
| [创建多维表格](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app/create)和[配置子表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/create) | `bitable:app` |
| [导入 Excel](https://open.feishu.cn/document/server-docs/docs/drive-v1/import_task/create)、[读取文件元数据](https://open.feishu.cn/document/server-docs/docs/drive-v1/file/batch_query)、[更新电子表格](https://open.feishu.cn/document/server-docs/docs/sheets-v3/data-operation/write-data-to-a-single-range)和[转交文档](https://open.feishu.cn/document/server-docs/docs/permission/permission-member/transfer_owner) | `drive:drive` 可覆盖这些操作。使用细分授权时需覆盖导入、元数据、电子表格读写、素材和文档权限管理 |

同一 Windows 账号的桌面版和 Web 版共用飞书绑定。用 `Win + R` 打开下列 Windows 路径，系统会自动替换当前用户目录。无需设置发送者的盘符。

| 文件 | 路径 |
| --- | --- |
| 桌面版下载并校验的排班 | `%APPDATA%\w-assistant\data\全新直播间排班表.xlsx` |
| 独立 Web 服务下载并校验的排班 | 项目目录下的 `backend/data/全新直播间排班表.xlsx` |
| 两种入口共用的飞书预览 | `%APPDATA%\w-assistant\settings\feishu-roster\全新直播间排班表.xlsx` |

#### 日常同步

在「飞书同步 → 排班表」中点击「立即同步」，总控会从钉钉下载排班、核对 Excel 原件，并同步到已绑定的飞书电子表格和排班多维表格。这一路径不启动千川。「业绩汇总 → 自动采集」也会在钉钉下载成功后后台同步同一份原件。飞书失败不影响本次千川采集，可点「重试上传」复用本机已校验的文件。手动选取的排班仅在当前窗口使用。

- 「原版排班表」按月展示最近一次同步成功的 Excel，可切换工作表、缩放或点选单元格查看全文。「打开电子表格」进入飞书对应月份。
- 「关联多维表格」可按月份、岗位和关键词检索同一原件拆出的班次，点击工作表和单元格编号返回原表。「打开多维表格」进入飞书排班子表。原件行的「附件」是完整 Excel，「原始排班」是电子表格链接。

普通改班沿用电子表格链接。遇到新增月份或版式变化需要重新导入时，保留旧文档，核对新表后更新入口。新文档转交给已绑定的个人账号，应用保留编辑权限。飞书中的修改不会回写钉钉。原表和飞书转换效果有差异时以 Excel 附件为准。

如需管理其他文档，点击总控右上角的「系统设置」或按 `Ctrl+,`，在「飞书 → 文档与多维表格」点击「添加链接」并粘贴资源链接。每个链接都有独立的 App Token 和 Table ID，粘贴多维表格直链时会自动带入，也可在该项的高级设置中修改。

填齐应用凭证和多维表格链接后，总控会自动测试该表的读取权限。点击相应链接的「测试连接」可立即重试。添加、修改或移除链接后点击「保存」，下次打开时会按原顺序显示。升级前保存的链接会出现在第一项，已有密钥可继续使用。

普通链接不会自动接收排班。排班多维表格和电子表格可以同名，修改多维表格标题不影响原绑定。已绑定的链接被移除后，可用原应用重新添加同一个子表的直链恢复。

App ID 和 App Secret 可在飞书开放平台的「凭证与基础信息」中找到。已保存的密钥支持更换或清除。[飞书应用凭证说明](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token?lang=zh-CN)

#### 离线直播大屏

打开[飞书同步 → 直播大屏](http://127.0.0.1:28888/#feishu-live)，选择开播日期和直播间，再点「同步到飞书」。默认选择官方旗舰店和北京时间昨天。可选昨天、本月、上月或自定义起止日。只同步已下播的自营场次，跨零点归到开播当天。当天仍在直播的场次可在下播后重采。

同一次任务可勾选三家店。各店使用「直播监控」里的专用 Chrome 登录状态。同一家店已在监控时，结束监控后可继续。请在对应 Chrome 窗口手动完成登录或滑块验证。罗盘页面会显示本店进度，总控里的悬浮窗可以拖动、收起，点击「直播大屏」返回任务。中断后点「继续同步」沿用原日期与店铺，只补未完成的部分。

首次同步使用排班已确认的个人接收人，按店创建「店名-直播大屏」并转交所有权，应用保留编辑权限。点店铺行末的「数据」和「商品」打开对应子表。两张表都可按开播日期和场次 ID 筛选，用「查看大屏」回到罗盘。商品按场次和商品 ID 区分。金额单位为元，比例按百分比显示。罗盘没有提供的指标留空，包括非活动场次的四项消费券指标。重复同步只新增缺少的记录，或更新指标有变化的记录。

### 8. 运行自动化测试

在项目根目录执行。

```powershell
node --test frontend/tests/*.test.js backend/tests/*.test.js
```

已安装 Google Chrome 时，可另行验证采集页的状态卡、指针和蓝光，以及千川油猴数据同步、行业榜单采集和通知遮罩处理。测试启动独立的无头 Chrome，使用模拟数据，无需登录或安装扩展。

```powershell
node --test backend/tests/collection_status.e2e.js backend/tests/qianchuan_script_sync.e2e.js backend/tests/qianchuan_log.e2e.js backend/tests/industry_flow.e2e.js backend/tests/notice_overlays.e2e.js
node --test backend/tests/automation_pointer.e2e.js
node --test backend/tests/dingtalk_roster.e2e.js
node --test backend/tests/feishu_sync.e2e.js backend/tests/live_archive.e2e.js
node --test backend/tests/browser_setup.e2e.js backend/tests/live_shop_settings.e2e.js backend/tests/live_compass.e2e.js backend/tests/managed_chrome.e2e.js backend/tests/live_chrome.e2e.js backend/tests/live_preview.e2e.js
node --test backend/tests/transcription_audio.e2e.js backend/tests/transcription.e2e.js backend/tests/transcription_asr.e2e.js
```

转录测试默认使用隔离的模拟直播间。验证编码视频需要带 libvpx 和 libopus 的 FFmpeg。实际识别测试还需安装模型并将 `WA_ASR_SAMPLES` 指向包含 `0.wav`、`1.wav`、`2.wav` 的[模型样音目录](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en/tree/8e40c43232a1c5c66c82111efc5820d3accca11b/test_wavs)。可用 `WA_ASR_MODEL` 指定测试模型目录。

更多配置、测试和 Windows 打包说明见[油猴脚本指南](frontend/README.md)与[本地总控指南](backend/README.md)。
