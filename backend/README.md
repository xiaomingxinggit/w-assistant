# 抖音直播多房间监控本地总控客户端 (Backend Desktop & Server)

本项目是基于 **Node.js + Electron** 构建的 Windows 本地总控客户端软件，负责通过 Playwright 采集三个独立 Chrome 窗口的直播与商品数据，进行多房间数据去重、指标流式计算、聚合分析与实时看板展示。千川数据独立归档。

---

## 核心架构与模块分工

```text
backend/
├── src/
│   ├── collector/              # 【采集接入层】
│   │   ├── server.js           # 本地 HTTP/SSE 服务 (默认 127.0.0.1:28888)
│   │   ├── managed-live.js     # Chrome 登录、启动和采集生命周期
│   │   ├── live-monitor.js     # 直播间分配、自动指令与启动配置
│   │   ├── browser-operations.js # 浏览器连接、任务互斥与退出清理
│   │   ├── industry/           # 罗盘行业榜单采集、校验与导出
│   │   ├── qianchuan-browser/  # 本机 Chrome 扩展连接、报表采集与任务恢复
│   │   └── qianchuan.js        # 千川归档接收、校验与查询
│   ├── calculator/             # 【计算引擎层】
│   │   └── engine.js           # 多房间状态管理、事件去重、流速与聚合计算
│   ├── storage/                # 【持久化层】
│   │   ├── industry.js         # 行业榜单 SQLite 和 JSON 归档
│   │   ├── store.js            # 千川归档、清除旧版直播缓存、CSV 报表导出
│   │   └── qianchuan.js        # 千川归档存储
│   ├── presentation/           # 【呈现与 UI 层】
│   │   ├── main.js             # Electron 桌面主进程、窗口与托盘管理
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

Windows 桌面版及本机 Web 版支持[三店直播监控](../README.md#5-三店直播监控)。总控在 `%APPDATA%\w-assistant\settings\live-monitor.json` 保存店铺、房间号和启动选项。每家店的登录状态由 Chrome 独立保存。现有配置键 chrome、edge、firefox 按顺序映射至 Chrome 01、02、03。

直播控制接口 `/api/control/live-monitor` 提供 initialize、start、stop 和 save 操作。每家店使用独立的本机临时端口，Playwright 通过 CDP 连接，并核对 Chrome 进程编号。仅在可信的本机环境使用，勿将这些端口转发到网络。点击「全部关闭」会结束专用 Chrome 进程并释放端口。

采集器直接处理监控页的响应，关闭或重试后旧页立即停止写入。实时指标表按房间展示八项指标，点击房间展开商品，支持按六项商品指标分别排序。

「直播画面」测试区复用数据页的罗盘播放器。仅本机同源总控可向 `/api/control/live-preview` 发送 open、close 请求。接口校验窗口和场次，只交换会话描述。浏览器通过 WebRTC 直接传送音视频，不配置外部中继，不保存录像，不把带签名的播放地址发给总控。每场最多同时连接三个总控页面。

罗盘专业版实时评论按房间和消息编号去重，内存中保留最近 50 条。使用现有数据推送，跨站请求不包含弹幕。收起画面不影响各店原有两个标签的采集。

---

## 本地启动与运行指南

### 1. 前置要求

- 推荐 Node.js 22.13 或更高版本，以使用内置 SQLite 保存千川归档。缺少 `node:sqlite` 时使用本地 JSON 文件。
- 服务模式的业绩汇总使用 `backend` 的运行依赖。桌面开发和打包还需安装开发依赖。

### 2. 独立服务模式启动 (无需图形界面，可在终端直接运行)
在终端中执行：
```bash
# 工作目录：项目根目录
npm ci --prefix backend --omit=dev
node backend/src/index.js
```
启动后，用本机浏览器访问 `http://127.0.0.1:28888` 查看大屏。独立服务通过 `HOST` 和 `PORT` 可修改监听地址与端口。千川归档接口仅接受本机请求。

桌面版和监听本机回环地址的独立服务都支持[通过 Playwright 扩展采集千川](../README.md#2-连接千川)。浏览器驱动在首次连接时加载。两个版本共用当前用户的扩展配置，各自将采集进度和待归档明细暂存在数据目录下的 `qianchuan-task.json`，完成或停止时移除。重启后需手动继续。

直播监控启动时等待罗盘大屏的实时上报。点击「立即刷新」会清除直播间数据和旧版直播缓存，收到新数据后重新显示。直播间断开超过心跳超时时间后移出看板。

### 3. 桌面客户端模式启动 (Electron 窗口)

在项目根目录运行以下命令。

```powershell
cd backend
npm install
npm start
```

### 4. 运行自动化测试
```bash
# 工作目录：项目根目录
node --test backend/tests/*.test.js
```

### 行业榜单

桌面版和 Web 版的[行业榜单](../README.md#3-采集行业榜单)与千川共享 Chrome 扩展设置。查询任务状态使用 `GET /api/industry/collection`。向该路径下的 `/start` 提交 `kind`（`product` 或 `merchant`）和 `period`（`实时`、`近1天`、`近7天` 或 `近30天`）。商品任务另传中文榜名 `board`，页面默认提交 `{"kind":"product","board":"总榜","period":"实时"}`。旧版商品请求和归档省略 `board` 时按商品卡榜处理。商家榜不传 `board` 且不支持实时。向 `/stop` 提交任务的 `id` 停止任务。浏览器控制只接受本机总控同源 JSON 请求。

总榜、搜索榜、直播榜和商品卡榜分别匹配 `market_hot_sale`、`search`、`live_product` 和 `product_card_hot_v2`。先校验店铺、接口、类目和筛选。命中当前周期时直接取首页数据。已捕获其他周期的同榜请求时，在当前罗盘页重放目标日期、周期和页码。原始请求仅在本次任务内使用，不写入归档。其他五张商品榜单按可见表格翻页，核验排名、表头和结束条件。

商家总榜通过 `mall/market/shop_rank` 采集，固定经营载体「不限」(`content_type=0`)。页面默认的商品卡请求 (`content_type=3`) 只用于获取参数。归档记录保留 `carrier`，旧商家记录按「商品卡」读取。

未监听到有效请求时，在当前页点击另一周期，捕获后按目标周期重放。临时网络或服务错误只重试失败页。按表格采集时，若首屏空白且有其他可选周期，切换周期后切回原选周期再读表。翻页失败时只点击表格内「加载失败」旁的刷新按钮。每页最多重试 3 次，间隔依次为 0.5、1、2 秒。登录或权限异常、筛选变化和数据校验失败会直接中止。

千川和行业榜单等待滑块验证时，任务状态保持 `running`，同时返回 `waitingForVerification: true`。总控在所有选项卡显示提醒。用户手动验证后自动复核店铺，等待中也能通过原任务的 `/stop` 接口停止。

完整榜单按批次保存。独立服务使用数据目录中的 `industry_rankings.db`，缺少 `node:sqlite` 的运行环境（包括 Electron 34）使用同目录下的 `industry_rankings/`，其中 `index.json` 保存历史索引，其余 JSON 文件按批次保存详情。通过 `GET /api/industry/reports` 查询批次，`GET /api/industry/reports/{id}` 预览，追加 `/csv` 或 `/json` 下载。清空千川数据不会删除榜单。榜单采集逻辑与离线测试参考 MyTest，见[许可说明](src/collector/industry/NOTICE.txt)。

### 千川自动采集日志

启动或继续「商品统计」「直播业绩」后，桌面版在 `%APPDATA%\w-assistant\data\logs\qianchuan.log` 追加日志，Web 版写入 `backend/data/logs/qianchuan.log`。每行是一条 UTF-8 JSON 记录，时间为北京时间。文件达到 5 MiB 后轮换，保留一份 `qianchuan.log.1`。日志与任务进度文件分开保存，停止或重启后仍可查看。

遇到「HTTP 无响应」，在文件末尾找到 `paused`，向上查看同一 `taskId` 的记录。

- `query` 中的 `stage` 是采集步骤，`path` 是接口路径，`durationMs` 是耗时毫秒数。状态 `status` 为 0 表示未取得 HTTP 状态码。查看 `reason` 和 Chrome 提供的 `networkError`，有时网络错误码会稍后出现在 `request_failed` 中。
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

桌面端和本机网页版共用当前操作系统用户的飞书设置。Windows 设置文件位于 `%APPDATA%\w-assistant\settings\feishu.json`，App Secret 通过 Windows DPAPI 绑定到当前用户加密保存。页面只显示密钥是否已设置。

同一套应用凭证可以配置多个文档或多维表格。设置接口按顺序读写 `resources` 列表，每项包含 `id`、`documentUrl`、`appToken` 和 `tableId`。旧版本保存的单个资源会作为列表第一项显示。

自动测试和「测试连接」共用本机接口 `POST /api/settings/feishu/test`。后端使用当前表单或已保存的凭证，向飞书取得应用访问令牌，再从目标数据表查询最多一条记录。多维表格链接未指定数据表时，后端先列出第一张表。测试结果只返回连接状态及原因，记录内容不会写入归档。

## Windows 打包与分发说明

安装依赖后，在 `backend` 目录运行以下命令。

```powershell
npm run build:win
```

默认便携版优先缩短启动时间。EXE 以未压缩方式保存运行文件，每次启动直接释放到独立临时目录，退出时清理。若需减小下载体积，可在 `backend` 目录改用 `npm run build:win -- --config.compression=normal`，启动时会多一次解压。

桌面包包含 Playwright Core 运行文件、业绩页使用的三个浏览器脚本、对应包信息和依赖许可文件。新增运行时依赖时，请同步更新 `package.json` 的 `build.files`。打包后在 `backend` 目录运行 `node --test tests/desktop_package.e2e.js`，用包内 Electron 验证 Playwright 加载和榜单归档。

打包会在 `backend/dist` 生成 Windows x64 便携版 `w-assistant-<版本>-win-x64.exe` 和对应的校验清单 `portable-update.json`。从 v1.1.1 起，「检测更新」通过 GitHub 正式发布页查询版本。发现新版时，客户端按该版本的清单校验下载文件的大小和 SHA-256，再提示重启更新。应用也会在启动后及运行期间每小时检查更新。

如果 v1.0.0 或 v1.1.0 提示 GitHub 限流，可从发布页下载最新 EXE，退出旧版后替换原文件。 [最新正式版](https://github.com/xiaomingxinggit/w-assistant/releases/latest)

Windows 桌面版统一使用 `%APPDATA%\w-assistant\data` 读写归档。首次启动时会创建该目录。

发布新版时，在 `backend` 目录递增包版本并重新打包。为构建所用提交创建 `v<版本>` 标签，将同一次打包生成的 EXE 和 `portable-update.json` 按原文件名一同上传，再将该版本发布为最新正式版。 [GitHub Releases](https://github.com/xiaomingxinggit/w-assistant/releases)
