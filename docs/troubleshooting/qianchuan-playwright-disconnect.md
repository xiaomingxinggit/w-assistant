# 千川标签页断连排查记录

2026-12-13 更新，适用于 Windows 本机 Web 总控通过 Playwright 扩展连接宿主机 Chrome 的采集方式。

**拦截特定的外部协议导航后，三店直播业绩采集连续两轮未再出现异常断连。** Chrome 或扩展内部为何断开调试连接仍未确认，商品采集全流程仍需单独复测。

## 现象与判断

「测试连接」成功后，千川能显示店铺、主页或数据页，约 5 至 10 秒后采集却中断。有时刚好看到直播计划的日期控件展开。此时 Chrome 和抖店仍可使用。

1. **Playwright 失去页面控制。** 调试目标脱离后，原来的 Playwright 页面对象可能触发 `close`。仅凭这个事件无法判断用户是否关了标签页。常见报错为 `Detached while handling command` 或 `Target page, context or browser has been closed`。
2. **任务清理临时页。** 任务结束、暂停或取消时，服务会尝试关闭任务打开的千川页、抖店页和已识别的直播详情弹窗，并断开扩展连接。页面从屏幕消失也可能发生在报错之后。

## 定位依据

直接进入千川和从抖店顶部「巨量千川」进入都曾复现。改走抖店可以沿用当前店铺，仍能观察到断连。排查期间油猴保持启用。

在同一次诊断中，Chrome 调试协议（CDP）记录到两次相同的事件顺序。时间相对于本次诊断开始。

| 事件 | 第一次 | 第二次 |
| --- | ---: | ---: |
| `Page.frameRequestedNavigation`，脚本发起 `bytedance://dispatch_message/` | 11,158 ms | 12,235 ms |
| `Target.detachedFromTarget`，调试目标脱离 | 11,163 ms | 12,237 ms |
| 两个事件的间隔 | 5 ms | 2 ms |

页面脚本尝试将隐藏 iframe 的 `src` 设为上述自定义协议地址。这类导航可用于网页与本地应用通信，常规 HTTP 接口监听无法说明它传递了什么消息，也无法据此确认本地应用已启动。

在本机试验中，监听 `navigate` 和限制 `frame-src` 均未能消除该导航事件。改为在写入 iframe 地址时拦截后，从点击入口到主动清理的 16 秒内，记录到 8 次写入尝试，该地址的导航事件为 0 次，页面保持可控。这些计数来自临时诊断。

## 当前处理

- [入口脚本](../../backend/src/collector/qianchuan-browser/entry.js)从抖店顶部唯一可见的「巨量千川」入口打开新页并核验来源。`prepareReportPage` 在当前文档安装拦截逻辑，同时通过 `addInitScript` 覆盖后续导航。
- `guardDispatch` 仅在任务控制的 `https://qianchuan.jinritemai.com` 顶层文档中处理 iframe 的 `src` 赋值和 `setAttribute('src', value)`。值必须完全等于 `bytedance://dispatch_message/`。带参数、不同路径和其他协议照常处理。未改动 Chrome 或 Windows 的全局设置。
- 主采集页断连后，[连接模块](../../backend/src/collector/qianchuan-browser/connection.js)最多等待约 2.5 秒，在同一浏览器上下文中查找同源且带原任务文档标记的新页面对象。不会仅凭网址接管用户已打开的千川页。
- [任务调度器](../../backend/src/collector/qianchuan-browser/tasks.js)对受保护的单次操作最多重连两次。恢复后重新[核验店铺和广告主身份](../../backend/src/collector/qianchuan-browser/shop.js)，无法确认时暂停并保留已暂存的进度。

### 日期控件用来补触发接口

[直播小时明细采集](../../backend/src/collector/qianchuan-browser/live.js) 优先监听当前计划的 `compareTrend` 请求。已拿到有效响应时跳过日期控件。请求已发出且仍在等待响应时，从发出起最多等 20 秒，期间不重复点击。

若进入详情后等了 1 秒仍未取得可用模板，且没有匹配的在途请求，才通过「昨天」「今天」交替触发刷新。首次触发后最多重试 3 次，间隔至少 3 秒。**实际逐日采集范围始终取自 Web 总控。** 看到日历展开只说明程序正在尝试触发接口，不能据此判定发生了断连。

## 复测结果与边界

| 检查项 | 结果 |
| --- | --- |
| 三店直播业绩 | 使用临时数据目录采集北京时间 2026-12-12 单日数据。两轮均取得三店非空明细。首轮有 1 条警告，第二轮约 49 秒完成，恢复原店铺且无警告。未写入正式归档。 |
| 商品与乘方计划 | 素材页停留超过 6.5 秒后仍能读取并核验账户，计划主列表可读。另有两页补充数据缺失，尚未确认原因。 |
| 日期控件 | 1 秒等待逻辑在上述实机复测后补充，由自动化测试覆盖。49 秒耗时对应调整前的实测。 |

## 再次出现时

1. 确认 Web 总控连接到已加载当前代码的服务，按 [README 的连接步骤](../../README.md#2-在-web-连接千川)测试扩展。若测试失败，先检查 Chrome 配置和扩展配对。测试成功只说明扩展通信正常。
2. 保留任务打开的标签页，检查登录、验证和弹窗提示。记录 Web 任务状态、失败阶段、报错及相对时间。任务已暂停时，处理提示后点击「继续」。
3. 若页面仍可操作，且仅提示「等待直播小时统计请求超时」或「等待直播小时统计响应超时」，分别检查接口是否触发、是否收到有效响应。单独出现 `Execution context was destroyed` 也可能是页面正在导航。
4. 若再次失去页面控制，对照上表核查任务清理前的事件顺序和协议地址。仅记录脱敏后的站点、协议路径和时差。不要提交 Token、Cookie、带参数的链接、账户标识或报表内容。

在项目根目录运行以下回归测试，覆盖入口、协议拦截、重连、日期触发和任务恢复。测试使用模拟页面，实际 Chrome 的断连行为需在宿主机复核。

```powershell
node --test backend/tests/qianchuan_entry.test.js backend/tests/qianchuan_connection.test.js backend/tests/qianchuan_hourly.test.js backend/tests/qianchuan_tasks.test.js
```
