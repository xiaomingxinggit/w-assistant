# w-assistant（抖音直播与千川数据助手）

w-assistant 通过 Tampermonkey 脚本采集抖音电商罗盘和巨量千川数据。Windows 本地总控实时展示多个直播间的指标，并按日期和店铺归档千川素材与乘方计划。

---

## 总体架构与数据流向

```text
电商罗盘大屏 → 罗盘哨兵采集多个直播间 → 本地总控 → 实时指标、商品数据、CSV 导出
巨量千川页面 → 小助手采集素材与计划   → 本地总控 → 按日期和店铺查看归档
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
- Google Chrome 或 Microsoft Edge
- 浏览器扩展 [Tampermonkey（油猴）](https://www.tampermonkey.net/)

---

## 快速上手与运行

### 1. 启动本地总控

首次启动前，在项目根目录安装文件解析、工作簿导出和图表依赖，然后启动服务。

```powershell
npm ci --prefix backend --omit=dev
node backend/src/index.js
```

启动后访问 [本地总控](http://127.0.0.1:28888)。

桌面模式从项目根目录进入 `backend`，安装依赖后启动 Electron。

```powershell
cd backend
npm install
npm start
```

### 2. 安装与更新油猴脚本

- 在线安装使用 GitHub `main` 分支的已发布脚本。打开链接后在 Tampermonkey 中确认安装。[安装已发布版本](https://raw.githubusercontent.com/xiaomingxinggit/w-assistant/main/frontend/src/douyin_sentinel.user.js)
- 本地导入使用当前项目中的脚本。将文件内容完整复制到 Tampermonkey 的「添加新脚本」编辑器并保存。[本地脚本](frontend/src/douyin_sentinel.user.js)
- 发布版本递增 `@version` 后，Tampermonkey 会按设置检查更新，也可以从管理面板手动检查。

### 3. 采集与查看

- **直播罗盘** 打开带有有效 `live_room_id` 的电商罗盘大屏，展开「罗盘哨兵」，点击「开始采集」。可以单独点击「开始商品采集」启用商品列表采集。
- **千川商品统计** 在「w-小助手 千川」的「商品统计」点击「一键采集三店」。推商品素材和乘方计划共用日期区间，默认采集截至归档日期的近 3 天。可点击「近3天」恢复默认区间，也可手动调整起止日期。采集完成后，可在总控按归档日期和店铺查看数据。
- **千川直播业绩** 在油猴「直播业绩」选择月份并启动抓取。每家店的小时明细会自动同步到本机后台，也可在「文件暂存与结果」点击「同步到后台」补传。打开总控「业绩汇总 → 业绩计算」，最新统计区间的店铺明细会自动带入，选择排班表即可生成业绩表。[油猴脚本指南](frontend/README.md#5-直播业绩)

桌面端和本机网页版也可以主动指挥油猴采集。安装 v1.21.0 或更高版本的油猴脚本，刷新已登录的罗盘大屏或千川页面，再打开总控右上角的「脚本控制」。选择目标页面和操作后发送，即可看到该页面的执行回执。启动千川任务时沿用目标页面当前的日期配置，采集进度可在该页油猴面板中查看。

### 4. 系统设置

点击总控右上角的「系统设置」，或在桌面端选择「设置 → 系统设置」。在「飞书」中填写一次自建应用的 App ID 和 App Secret，再到「文档与多维表格」粘贴资源链接。点击「添加链接」可继续添加其他文档或表格。每个链接都有独立的 App Token 和 Table ID，粘贴多维表格直链时会自动带入，也可在该项的高级设置中修改。

填齐应用凭证和多维表格链接后，总控会自动测试该表的读取权限。点击相应链接的「测试连接」可立即重试。添加、修改或移除链接后点击「保存」，下次打开时会按原顺序显示。升级前保存的链接会出现在第一项，已有密钥可继续使用。

App ID 和 App Secret 可在飞书开放平台的「凭证与基础信息」中找到。已保存的密钥支持更换或清除。[飞书应用凭证说明](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token?lang=zh-CN)

### 5. 运行自动化测试

在项目根目录执行。

```powershell
node --test frontend/tests/*.test.js backend/tests/*.test.js
```

更多配置、测试和 Windows 打包说明见[油猴脚本指南](frontend/README.md)与[本地总控指南](backend/README.md)。
