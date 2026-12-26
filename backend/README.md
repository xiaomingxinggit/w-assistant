# 抖音直播多房间监控本地总控客户端 (Backend Desktop & Server)

Windows 本地总控使用 **Node.js + Electron**，支持三店直播监控、千川采集、罗盘行业榜单和飞书同步。桌面版使用内置浏览器，独立 Web 服务沿用本机 Chrome。

---

## 核心架构与模块分工

```text
backend/
├── src/
│   ├── collector/              # 【采集接入层】
│   │   ├── server.js           # 本地 HTTP/SSE 服务 (默认 127.0.0.1:28888)
│   │   ├── managed-live.js     # 各店登录和直播监控生命周期
│   │   ├── live-archive/       # 下播场次采集与飞书写入
│   │   ├── feishu-workspace.js # 同步目录、文件登记和归属校验
│   │   ├── live-monitor.js     # 直播间分配、自动指令与启动配置
│   │   ├── browser-operations.js # 浏览器连接、任务互斥与退出清理
│   │   ├── industry/           # 罗盘行业榜单采集、校验与导出
│   │   ├── qianchuan-browser/  # 千川报表采集、任务恢复与 Web 扩展连接
│   │   └── qianchuan.js        # 千川归档接收、校验与查询
│   ├── calculator/             # 【计算引擎层】
│   │   └── engine.js           # 多房间状态管理、事件去重、流速与聚合计算
│   ├── storage/                # 【持久化层】
│   │   ├── industry.js         # 行业榜单 SQLite 和 JSON 归档
│   │   ├── store.js            # 千川归档、清除旧版直播缓存、CSV 报表导出
│   │   └── qianchuan.js        # 千川归档存储
│   ├── presentation/           # 【呈现与 UI 层】
│   │   ├── main.js             # Electron 桌面主进程、窗口与托盘管理
│   │   ├── browser/            # 内置浏览器、店铺会话和本机弹窗处理
│   │   ├── preload.js          # Electron 预加载脚本
│   │   └── renderer/           # 弹性自适应多房间作战大屏 (HTML/CSS/JS)
│   │       ├── index.html      # 总控、直播罗盘与千川看板
│   │       └── performance/    # 业绩计算与兼职计费
│   └── index.js                # 无图形界面独立运行服务入口
├── tests/                      # 自动化测试套件
│   ├── calculator_engine.test.js # 计算引擎、多房间聚合、去重与超时测试
│   ├── collector_server.test.js  # 本地 HTTP 接口与 CSV 导出集成测试
│   └── qianchuan_snapshots.test.js # 千川归档接口与存储测试
├── package.json
└── README.md
```

---

## 直播监控

Windows 桌面版及本机 Web 版支持[三店直播监控](../README.md#5-三店直播监控)。总控在 `%APPDATA%\w-assistant\settings\live-monitor.json` 保存店铺、房间号和启动选项。配置键 `chrome`、`edge`、`firefox` 依次对应三个监控位置，各店登录状态独立保存。

直播控制接口 `/api/control/live-monitor` 提供 `initialize`、`start`、`stop` 和 `save` 操作。桌面版使用店铺对应的内置页面。独立 Web 版每店启动一个专用 Chrome，Playwright 通过本机临时端口连接并核对进程编号，请勿转发端口。「全部关闭」释放监控页面或专用进程，保留登录资料。

采集器直接处理监控页的响应，关闭或重试后旧页立即停止写入。实时指标表按房间展示八项指标，点击房间展开商品，支持按六项商品指标分别排序。

「直播现场」复用数据页的罗盘播放器。仅本机同源总控可向 `/api/control/live-preview` 发送 open、close 请求。预览接口校验窗口和场次，只交换会话描述。浏览器通过 WebRTC 直接传送音视频，不配置外部中继，不保存录像，不把带签名的播放地址发给总控。每场最多同时连接三个总控页面。

罗盘专业版实时评论按房间和消息编号去重，内存中保留最近 50 条。使用现有数据推送，跨站请求不包含弹幕。收起画面不影响各店原有两个标签的采集。

### 语音模型与转录

在「直播现场」按需下载语音模型。手动安装可从[固定版本的模型目录](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en/tree/8e40c43232a1c5c66c82111efc5820d3accca11b)下载 `encoder.int8.onnx`、`decoder.int8.onnx` 和 `tokens.txt`，放入 `%LOCALAPPDATA%\w-assistant\models\sherpa-onnx-streaming-paraformer-bilingual-zh-en`，重启总控。启用前核对文件大小和 SHA-256。源码运行请保留 npm 平台可选依赖，Windows x64 使用 `sherpa-onnx-win-x64`。

本机同源总控通过 `POST /api/control/live-transcription` 发送 JSON，支持 `install`、`start`、`stop`、`history`、`read`。启动按窗口和当前房间校验，停止按转录会话 ID 匹配。每路从已接入数据页取得独立音轨，共用本机识别进程，通过 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 运行流式 Paraformer，再用 [opencc-js](https://github.com/nk2028/opencc-js) 转简体。最后一路结束时释放进程。

`live:transcription` 仅向本机同源总控推送各路最近 40 段和当前草稿。音频只在内存中短暂缓冲。每次转录从第一段定稿开始写入独立 JSONL 文件，桌面版保存在 `%APPDATA%\w-assistant\data\transcripts\`，Web 版保存在 `backend/data/transcripts/`。复盘读取已保存段落，导出完整场次的 UTF-8 TXT。文稿保留至手动删除。

---

## 本地启动与运行指南

### 1. 前置要求

- 推荐 Node.js 22.13 或更高版本，以使用内置 SQLite 保存千川归档。缺少 `node:sqlite` 时使用本地 JSON 文件。
- 服务模式的业绩汇总使用 `backend` 的运行依赖。桌面开发和打包还需安装开发依赖。
- 从源码使用钉钉同步或打包时，需要 Windows x64 自带的 .NET Framework 编译器及 WinMetadata。首次同步会按需编译下载组件，也可在 `backend` 目录运行 `node scripts/build-roster.js`。两种桌面版已包含组件。

### 2. 独立服务模式启动 (无需图形界面，可在终端直接运行)
在终端中执行：
```bash
# 工作目录：项目根目录
npm ci --prefix backend --omit=dev
node backend/src/index.js
```
启动后，用本机浏览器访问 `http://127.0.0.1:28888` 查看大屏。独立服务通过 `HOST` 和 `PORT` 可修改监听地址与端口。千川归档接口仅接受本机请求。

监听本机回环地址的独立服务通过 Chrome 的 [Playwright 扩展采集千川](../README.md#2-连接千川)和行业榜单。直播监控和下播场次归档共用各店专用 Chrome 的登录资料，无需扩展。

直播监控启动时等待罗盘大屏的实时上报。点击「立即刷新」会清除直播间数据和旧版直播缓存，收到新数据后重新显示。直播间断开超过心跳超时时间后移出看板。

### 3. 桌面客户端模式启动 (Electron 窗口)

在项目根目录运行以下命令。

```powershell
cd backend
npm ci
npm start
```

主进程向采集服务传入 [EmbeddedBrowser](src/presentation/browser/index.js)。千川、行业榜单、直播监控和下播场次归档直接使用 Electron 的 `WebContentsView`，无需本机 Chrome、扩展或连接令牌。两种运行模式各自在数据目录的 `qianchuan-task.json` 暂存千川进度和待归档明细，完成或停止时移除，重启后需手动继续。

- 店铺会话按完整店名保存在 `%APPDATA%\w-assistant\shop-browser`。同店手动页面与采集页共用登录状态。正常完成且无需切回账户时，正在查看的千川计划页转为手动标签，其余任务标签自动关闭。普通标签页使用独立的内存会话，只接受公网 HTTPS 网址。
- 「跟随采集」优先显示待验证页。可关闭「自动跟随」，登录和验证由用户完成。窗口内容区宽度达到 1200 像素时可[分屏浏览](../README.md#桌面版内置浏览器)。
- 内置浏览器在本机识别公告和遮罩，保留登录、验证、表单和操作确认框。仅将站点、分类、尺寸、按钮数量等结构信息记入 `shop-browser\overlay-samples.jsonl`。记录失败时保留弹窗，不调用外部 AI。

### 4. 运行自动化测试

在 `backend` 目录安装开发依赖后执行。第二条命令启动 Electron，用模拟站点验证店铺隔离、登录状态持久化、普通标签、弹窗处理、验证提示和分屏，无需 Chrome。

```powershell
npm test
node --test tests/embedded.e2e.js tests/shop_browser.e2e.js
```

验证 Windows 构建时，可在 PowerShell 中先执行 `$env:WA_TEST_ASAR = (Resolve-Path .\dist\win-unpacked\resources\app.asar).Path`，再运行上面的 Electron 测试。测试结束后执行 `Remove-Item Env:WA_TEST_ASAR` 恢复源码测试。

### 行业榜单

桌面版[行业榜单](../README.md#3-采集行业榜单)优先使用内置浏览器当前选中的店铺，未选中店铺时使用 chikoku鞋类旗舰店。独立 Web 版与千川共用 Chrome 扩展设置。两种入口均核对店铺名称和账户 ID。

查询任务状态使用 `GET /api/industry/collection`。向该路径下的 `/start` 提交 `kind`（`product` 或 `merchant`）和 `period`（`实时`、`近1天`、`近7天` 或 `近30天`）。商品任务另传中文榜名 `board`，页面默认提交 `{"kind":"product","board":"总榜","period":"实时"}`。旧版商品请求和归档省略 `board` 时按商品卡榜处理。商家榜不传 `board` 且不支持实时。向 `/stop` 提交任务的 `id` 停止任务。浏览器控制只接受本机总控同源 JSON 请求。

总榜、搜索榜、直播榜和商品卡榜分别匹配 `market_hot_sale`、`search`、`live_product` 和 `product_card_hot_v2`。先校验店铺、接口、类目和筛选。命中当前周期时直接取首页数据。已捕获其他周期的同榜请求时，在当前罗盘页重放目标日期、周期和页码。原始请求仅在本次任务内使用，不写入归档。其他五张商品榜单按可见表格翻页，核验排名、表头和结束条件。

商家总榜通过 `mall/market/shop_rank` 采集，固定经营载体「不限」(`content_type=0`)。页面默认的商品卡请求 (`content_type=3`) 只用于获取参数。归档记录保留 `carrier`，旧商家记录按「商品卡」读取。

未监听到有效请求时，在当前页点击另一周期，捕获后按目标周期重放。临时网络或服务错误只重试失败页。按表格采集时，若首屏空白且有其他可选周期，切换周期后切回原选周期再读表。翻页失败时只点击表格内「加载失败」旁的刷新按钮。每页最多重试 3 次，间隔依次为 0.5、1、2 秒。登录或权限异常、筛选变化和数据校验失败会直接中止。

千川和行业榜单等待滑块验证时，任务状态保持 `running`，同时返回 `waitingForVerification: true`。总控在所有选项卡显示提醒。用户手动验证后自动复核店铺，等待中也能通过原任务的 `/stop` 接口停止。

完整榜单按批次保存。独立服务使用数据目录中的 `industry_rankings.db`，缺少 `node:sqlite` 的运行环境（包括 Electron 34）使用同目录下的 `industry_rankings/`，其中 `index.json` 保存历史索引，其余 JSON 文件按批次保存详情。通过 `GET /api/industry/reports` 查询批次，`GET /api/industry/reports/{id}` 预览，追加 `/csv` 或 `/json` 下载。清空千川数据不会删除榜单。榜单采集逻辑与离线测试参考 MyTest，见[许可说明](src/collector/industry/NOTICE.txt)。

### 钉钉排班同步

Windows 上「业绩汇总 → 自动采集」先调用 [ReadRoster.cs](native/ReadRoster.cs) 编译的下载组件，再连接千川。组件改编自 PushCenter，见[许可文件](native/LICENSE-PushCenter.txt)。它只操作电脑版钉钉的搜索、文档预览和另存为。需要简体中文 OCR，文档下载应弹出「另存为」。前台窗口切换、同名文档不唯一或文件名不符时停止操作。

「飞书同步 → 排班表」也使用同一组件。助手按屏幕缩放调整布局，以 Windows 事件唤醒窗口检查。文档定位优先使用 MSAA，辅助功能接口不足时在受限的搜索区域使用 OCR。点击前复核窗口、指针和目标，下载后校验工作簿并尝试关闭本次新增的排班标签。取消时先通知原生助手恢复窗口。

本次下载在 `%TEMP%\w-assistant\roster` 使用唯一文件名。工作簿不超过 24 MB，且能识别目标店铺在采集区间内的主播班次，才会替换数据目录下的 `全新直播间排班表.xlsx`。补采历史月份时使用本次区间的小时明细，次月首日只用于匹配跨夜班。排班月份倒退，或同月新旧工作簿均有修改时间且新文件时间更早时，保留旧表。缺少修改时间时无法据此判断同月版本先后。

同源总控通过 `GET /api/qianchuan/collection/schedule` 读取原件。同步暂停时，在业绩汇总区导入有效的 `.xlsx` 或 `.xls` 后点击「继续」，只向本机提交任务编号和 `manualRoster: true`。手选文件在当前窗口解析，刷新后需重新选择。直接继续则重试钉钉。非 Windows 环境保留原来的千川采集和手动导入。

### 千川自动采集日志

启动或继续「商品统计」「直播业绩」后，桌面版在 `%APPDATA%\w-assistant\data\logs\qianchuan.log` 追加日志，Web 版写入 `backend/data/logs/qianchuan.log`。每行是一条 UTF-8 JSON 记录，时间为北京时间。文件达到 5 MiB 后轮换，保留一份 `qianchuan.log.1`。日志与任务进度文件分开保存，停止或重启后仍可查看。

遇到「HTTP 无响应」，在文件末尾找到 `paused`，向上查看同一 `taskId` 的记录。

- `query` 中的 `stage` 是采集步骤，`path` 是接口路径，`durationMs` 是耗时毫秒数。状态 `status` 为 0 表示未取得 HTTP 状态码。查看 `reason` 和浏览器提供的 `networkError`，有时网络错误码会稍后出现在 `request_failed` 中。
- `reason` 为 `timeout` 表示请求超时，`fetch_failed` 表示页面发起的请求失败，`context_destroyed` 表示页面执行环境已失效。
- `session_close` 标记程序开始清理会话。若之前出现 `page_closed` 或 `disconnected` 且 `closing` 为 `false`，表示任务尚在运行时已观察到关页或断连。

日志含采集日期、进度和店铺提示。分享前可截取相关任务的末尾记录。日志不保存请求头、网址参数、请求体、响应正文或原始异常文本。

### 千川数据

总控按归档日期和店铺展示推商品素材、素材关联商品、乘方商品及计划。油猴脚本中，素材和乘方计划共用采集区间，默认选中截至归档日期的近 3 天。后台按指定归档日期保存数据，素材视图显示实际采集区间并保留千川返回顺序。

可以搜索名称或 ID，展开记录查看指标和原始字段。相邻日期都有素材归档时，顶部显示素材数量与增减对比。

小助手采集后的归档会自动同步。仍保留明细的本地归档可通过小助手的「同步到后台」补传。同步成功后，在总控查看完整明细。素材关联商品在千川打开对应明细时同步，多页明细会标出已采集的数量。乘方商品页展示采集列表及对应归档的排名标记。

### 业绩汇总

油猴采集的直播小时明细按店铺、归档日期和采集区间保存，自动回传和手动补传共用 `POST /api/qianchuan/live-performance`。在本机可通过 `GET /api/qianchuan/live-performance` 查询，支持按 `shop`、`date`、`startDate` 和 `endDate` 筛选。重复发送同一份归档只保留一份，旧数据不会覆盖新数据。

打开本机总控「业绩汇总」时，页面自动读取最新统计区间的店铺明细。选择「汇总全直播间」或「汇总分直播间」，上传 Excel 排班表即可生成业绩表。也可按店铺手动导入 Excel 或 CSV，自动同步时会保留手选文件。在「文件暂存与结果」点击店铺旁的「原始表」可下载该店用于计算的明细。

切到同一行的「兼职计费」可沿用汇总时选择的排班表，也可单独上传排班表，查看兼职班次、工时及匹配到的成交金额。三个页签都在浏览器本地处理文件。

---

## 系统设置

桌面端和本机网页版共用当前操作系统用户的飞书设置。Windows 设置文件位于 `%APPDATA%\w-assistant\settings\feishu.json`，App Secret、个人云盘访问令牌和刷新令牌通过 Windows DPAPI 绑定到当前用户加密保存。页面只显示密钥是否已设置。

同一套应用凭证可以配置多个文档或多维表格。设置接口按顺序读写 `resources` 列表，每项包含 `id`、`documentUrl`、`appToken` 和 `tableId`。旧版本保存的单个资源会作为列表第一项显示。

自动测试和「测试连接」共用本机接口 `POST /api/settings/feishu/test`。后端使用当前表单或已保存的凭证，向飞书取得应用访问令牌，再从目标数据表查询最多一条记录。多维表格链接未指定数据表时，后端先列出第一张表。测试结果只返回连接状态及原因，记录内容不会写入归档。

### 飞书排班

独立同步和千川业绩采集共用 [FeishuSync](src/collector/feishu-sync.js)。按[扫码连接](../README.md#扫码连接)或[手动配置](../README.md#手动配置)设置个人账号。当前用户设置目录下的 `feishu-roster-sheet.json` 保存应用、目标摘要、已确认的接收人 Open ID 和电子表格绑定。目标摘要为 `SHA-256([appId, appToken, tableId].join('/'))`。禁止在源码、安装包或日志中写入真实绑定和凭证。

同源接口 `POST /api/feishu/sync/connect` 接受 `start`、`status`、`cancel`、`retry`、`confirm` 和 `disconnect` 操作。先扫码创建或选择应用。新建或恢复个人云盘绑定时，接口再次返回 `phase: "waiting"` 和 `personalDrive: true`，需用同一账号扫描新二维码。助手核对用户 Open ID 与应用所有者，确认绑定后启用凭证。日常同步按需刷新用户令牌。暂存的应用可跨重启继续审批。

本机同源接口 `POST /api/feishu/sync/setup` 收到空对象时只读核对已保存的应用、所有者、权限和同步区。扫码和手动配置预览均返回 `restore`、`resume`。手动确认只接受核对后返回的单次 `ticket`，五分钟内有效。后台重新核对并持有排班与设置锁，在 `feishu-roster-setup.json` 暂存建表进度。转交失败可在修复权限后重新核对并继续。若建表或导入结果不确定，停止重复提交。初始化不触发钉钉、千川或三店采集。

[FeishuWorkspace](src/collector/feishu-workspace.js) 按 `workspace.personalRoot` 区分两种存放方式。

- 个人云盘使用用户身份，在根目录复用或新建本人所有的「小助手同步」。首次登记时核对目录、文件类型、名称和所有者，已有「直播间排班表」多维表格及子表通过字段校验后复用，缺失时补建。新表关闭链接分享和外部访问，已有表保留分享设置。个人文件无需转交。
- 手动配置及已登记在应用云空间的旧绑定沿用应用身份，原表不移动。文件夹向本人共享阅读权限，新文档以 `stay_put=true` 转交给本人，应用保留编辑权限。

两种方式均在应用云空间根目录保存同步区、排班、各店大屏及各版电子表格的 JSON 登记。登记包含应用、所有者、目录和表格标识，使用 App Secret 计算 HMAC-SHA256，不含应用密钥、工作簿或班次数据。更换密钥会使已有签名失效。

本机第 2 版绑定需包含 `workspace`。已登记的表按标识恢复，每批写入前重查目录、登记文件和文档所有者。遇到重名无法区分、原表被替换或校验失败时停止写入。首次访问时移除没有专用目录的旧版排班和直播大屏本机关联、续传记录及旧专用资源 `ai-data-roster`。普通链接、手动凭证、本地原件和飞书云端文档保留。解除绑定后仅粘贴链接不会重新启用同步。

首次登记个人云盘中的原版电子表格时，须核对工作表、版式和单元格内容与本次或上次 Excel 原件一致。缺少电子表格时导入 Excel 原件并保存任务以便重试。普通改班按原件差异写入原表并回读。布局发生变化时导入新表并保留旧文档。多维表格中的原件行以 `wa:file:` 开头，班次以 `wa:shift:` 开头，未受管的记录和用户新增列予以保留。

同源总控通过 `GET /api/feishu/sync` 查询状态，`/workbook` 和 `/records` 读取上次成功同步的缓存原件和对应班次。向同一路径下的 `/start`、`/stop`、`/retry` 发送 POST 请求可下载并同步、取消或用本地副本重试。不同窗口通过设置目录中的文件锁串行写入。预览缓存与 Windows 本机设置共用目录，请保护当前用户的文件访问权限。

在 `backend` 目录执行 `node --test tests/feishu*.test.js tests/dingtalk*.test.js tests/qianchuan_tasks.test.js`。本机有 Chrome 时可运行 `node --test tests/dingtalk_roster.e2e.js tests/feishu*.e2e.js`，测试使用合成排班、模拟下载和隔离的飞书接口。

### 飞书离线直播大屏

本机同源接口 `GET /api/feishu/live` 提供状态和已完成绑定的子表入口。向 `/api/feishu/live/start` 发送 JSON 对象，包含 `shops`（已配置的店名数组）、`from` 和 `to`（北京时间开播日期，格式 YYYY-MM-DD，包含首尾）。向同一路径下的 `/stop` 和 `/resume` 发送当前任务 `id` 可停止或继续。各店独立运行，和其他采集任务共享浏览器互斥控制。

[直播大屏采集](src/collector/live-archive/collect.js) 复用各店的直播登录状态，桌面版打开内置罗盘页，独立 Web 版打开专用 Chrome。同店监控和归档不能同时运行。按大屏配置的分组上限读取 31 个场次指标、两项固定成交金额及 21 个商品指标。以场次 ID 和商品 ID 校验分页和各组记录集合。只将确认完整的数据交给[飞书写入](src/collector/live-archive/feishu.js)。如返回新指标、字段类型变化或已有同场托管商品与来源冲突，保留已有数据并提示核对。

本机用户设置目录下的 `live-archive` 保存任务状态、各店多维表格绑定和已校验场次。归档沿用排班的账号和同步文件夹，优先按登记恢复。个人云盘首次登记时复用符合要求的「店名-直播大屏」，逐一检查「直播大屏-数据」「直播大屏-商品」的字段，只补建缺少的子表。写后按字段回读验证。若创建结果不确定，先核对同步文件夹和本机绑定，避免重复建表。

在 `backend` 目录运行 `node --test tests/live_archive*.test.js`。安装 Chrome 后运行 `node --test tests/live_archive.e2e.js tests/collection_status.e2e.js` 验证进度、恢复与验证码交互。测试使用合成数据和本机隔离目录。

## Windows 打包与分发说明

在 Windows x64 上准备好 .NET Framework 编译器和 WinMetadata，在 `backend` 目录运行以下命令。打包前自动编译钉钉排班组件和独立更新助手。

```powershell
npm ci
npm test
npm run build:win
node --test tests/desktop_package.e2e.js tests/software_update.e2e.js
```

一次构建在 `backend/dist` 生成以下发布文件。

| 文件名 | 用途 |
| --- | --- |
| `w-assistant-Setup-<版本>-win-x64.exe` | NSIS 安装版，安装到当前用户目录 |
| `w-assistant-<版本>-win-x64.exe` | 免安装版，运行时释放到独立临时目录，退出时清理 |
| `portable-update.json` | 旧版便携客户端使用的免安装包文件大小和 SHA-256 |

默认以未压缩方式保存运行文件。若需减小下载体积，可改用 `npm run build:win -- --config.compression=normal`，免安装版启动时会多一次解压。

桌面包包含 Playwright Core、业绩页依赖、钉钉排班组件、语音识别运行库、更新助手和许可文件。语音模型单独下载。新增运行时依赖时，请同步更新 `package.json` 的 `build.files` 或 `build.win.extraResources`。上述检查涵盖两个 EXE 的产品版本和图标、兼容清单、包内 Electron 运行依赖，以及本机 Chrome 中的更新界面。设置 `WA_ASR_SAMPLES` 后还会验证包内识别进程。

从 v1.8.0 起，桌面版启动 5 秒后和每小时检查一次 [GitHub 最新正式版](https://github.com/xiaomingxinggit/w-assistant/releases/latest)。可在「软件更新」里关闭自动检查。「帮助 → 检测更新」始终支持手动检查。网页、开发模式和 `win-unpacked` 不执行安装。

检查优先读取 GitHub API，限流或连接失败时尝试同仓库发布页的附件列表。仅接受更高的正式版本和与当前安装方式匹配的唯一 EXE。点击「下载更新」后才下载，核对可用的文件大小和 GitHub 提供的 SHA-256，校验失败可重新下载。安装前需要用户再次确认。监控、转录、采集、模型下载或同步期间不能重启，任务结束后可重试。

独立助手复核文件，等待主进程退出。安装版运行同版本的 NSIS 安装包并重启，免安装版按当前文件名原位替换。新版窗口成功打开后才删除免安装版备份，若新版提前退出则尝试恢复旧版。两种版本保留当前用户的数据目录。

千川油猴从 1.26.1 起，在采集或同步期间以 `X-W-Assistant-Collecting: 1` 标记轮询请求。手动启动的任务在下次轮询时被识别，正常轮询间隔为 2 秒。收到空闲状态或页面失联满 75 秒后解除该页面的限制。旧脚本仍可连接，更新前需自行确认已完成采集。

如果 v1.0.0 或 v1.1.0 提示 GitHub 限流，可从发布页下载最新 EXE，退出旧版后替换原文件。 [最新正式版](https://github.com/xiaomingxinggit/w-assistant/releases/latest)

Windows 桌面版统一使用 `%APPDATA%\w-assistant\data` 读写归档。首次启动时会创建该目录。

发布新版时，在 `backend` 目录同步递增包和锁文件中的版本，重新打包。为构建所用提交创建 `v<版本>` 标签，在 [GitHub Releases](https://github.com/xiaomingxinggit/w-assistant/releases) 按原名上传同次构建的两个 EXE 和 `portable-update.json`。核对两个附件的 SHA-256 后发布为最新正式版。
