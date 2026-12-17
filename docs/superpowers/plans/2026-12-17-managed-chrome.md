# 三店 Chrome 监控实施计划

依据 [三店监控设计](../specs/2026-12-17-managed-chrome-design.md)，使用现有 Node.js、playwright-core 和 Windows Chrome，沿用总控事件、八项直播指标与六项商品指标。

## 交付与验证

- [x] 用隔离的 Chrome 测试概览、换店、未开播、弹页和两种指标预设，再实现 backend/src/collector/live-compass.js。
- [x] 先验证原始响应解析、错房间、顺序和缺失数据，再实现 backend/src/collector/live-data.js。只接受当前页面对应类型的数据。
- [x] 为 backend/src/collector/managed-live.js 和服务入口添加独立目录、初始化、并发重复启动、重试、关闭和旧页失效测试，接入真实管理器。
- [x] 先修改总控交互测试，再替换直播监控区的脚本安装、扩展检查入口，增加每家店的初始化、重试及全部关闭。保留已有店铺、场次和随总控启动设置。
- [x] 运行前后端测试和真实 Chrome 多窗口回归，验证三目录重启仍隔离、六页去重、关停清理。启动本机服务检查登录与真实数据，记录需用户验证的环节。

实测使用标准 Chrome 启动，再由 Playwright 连接并核对进程。三店均成功接入，重复启动仍保留六个大屏标签，直播和商品持续更新。
