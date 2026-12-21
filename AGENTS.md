# Repository Guidelines

## Superpowers 开发工作流

- 本项目默认使用仓库内的 Superpowers。先遵循当前目录适用的 `AGENTS.md` 或 `AGENTS.override.md`，项目约定优先于技能中的通用流程。
- 开始开发任务时先读取 [using-superpowers](.agents/skills/using-superpowers/SKILL.md)，再按任务选择技能。技能文档中的 `superpowers:<名称>` 对应仓库根目录下的 `.agents/skills/<名称>/SKILL.md`。有同名全局技能或插件时，优先使用仓库内的版本。
- 新功能或较大改动先用 `brainstorming` 明确需求，再用 `writing-plans` 制定计划。缺陷排查使用 `systematic-debugging`。实现时按项目约定使用 `test-driven-development`，需要时使用子代理、工作树和代码审查技能。
- 交付前使用 `verification-before-completion`，通过实际入口或项目规定的检查验证结果。简单改动按规模采用相应步骤，分支、工作树、文档和提交按项目约定及任务授权处理。

## Project Structure

`w-assistant` collects Douyin Compass and Qianchuan data and displays it in a
local Windows dashboard. Use the registered `w-assistant` checkout for project
work. Its GitHub repository is `xiaomingxinggit/w-assistant`.

- `frontend/src/douyin_sentinel.user.js` contains the Tampermonkey userscript.
  `frontend/tests/` covers capture, parsing, and Qianchuan collection.
- `backend/src/` separates collection, calculation, storage, and Electron
  presentation. `backend/tests/` covers the service and desktop contracts.

## Current Project Context

- 千川推商品素材和乘方计划共用采集区间。北京时间决定默认归档日，默认区间为截至归档日的近 3 天，支持手动调整起止日期。采集区间与归档日期分别记录。
- 千川悬浮入口支持拖动并记住位置。检查拖动交互时，同时验证点击可以正常展开面板。
- 千川「直播业绩」按店铺采集小时明细，支持继续暂停的任务、导出 CSV，以及通过 `/api/qianchuan/live-performance` 自动同步或手动补传。本月采集截至北京时间当天，历史月份包含次月 1 日。自定义区间一次最多 32 天。
- 总控「业绩汇总」的实现位于 `backend/src/presentation/renderer/performance/`，自动读取最新统计区间的店铺明细，也支持手动导入 Excel 或 CSV。「业绩计算」和「兼职计费」在本地读取排班表和小时明细，使用 `backend` 的 npm 运行依赖。
- Windows x64 同时提供 NSIS 安装版和免安装版。在 `backend` 目录运行 `npm run build:win`，发布时一起上传同次构建生成的两个 EXE 和供旧版使用的 `portable-update.json`。桌面版从 GitHub 最新正式版查找同类型更新，支持定时检查和「帮助 → 检测更新」。用户点击后下载，核对文件大小和 SHA-256，用户确认且没有运行任务时才由独立助手安装并重启。

## Build, Test, and Development Commands

Keep prerequisites and commands current in `README.md`. Cover dependency
installation, local startup, and testing. Include build, formatting, and lint
commands when the toolchain provides them. Specify the working directory for
commands that run outside the repository root.

## Coding Style and Naming

Follow the selected language’s formatter for indentation and layout. Match
neighboring files for naming and use names that identify the stream, metric,
or operation a module handles. Keep units explicit in metric names where the
unit could be ambiguous.

Use ordinary spaces as separators in UI copy, labels, statuses, prompts, and
list summaries. Replace middle dots (`U+00B7`) in historical data at display
time. Check examples, test assertions, and API-facing display text for the
same rule.

## Testing Guidelines

Use the test runner’s discovery conventions and name tests for the behavior
they verify. For changes to calculations or stream status, check relevant cases
such as missing data, delayed updates, and duplicate events. Use synthetic
fixtures for reproducible checks and record any coverage target when one is
adopted.

## Commits and Pull Requests

Use short, imperative commit subjects such as `Fix duplicate stream summaries`.
In a pull request, explain the behavior change, link the related issue if one
exists, and list the checks you ran. Include screenshots for visible UI changes
and call out any setup or configuration changes reviewers need to reproduce.

---

# 全局 UI 设计与代码规范

在执行全新 UI 设计或重构现有页面/组件时，默认优先调用已安装的 `apple-design`、`frontend-design`、`animate` 技能，并严格遵守以下标准：

## 1. 界面文案极简克制（禁止 AI 味文字堆砌）
- 保持界面干净、直观、有呼吸感。
- **禁止**在页面上塞入多余的解释性小字、装饰性英文标签（eyebrow）、长段功能介绍、空洞的营销口号或啰嗦的操作引导提示。
- 能通过图标、控件状态、视觉层级和清晰排版直接表达的信息，绝不额外添加说明文字；只保留用户真正需要看的标题、数据和操作按钮。

## 2. 新建 UI 设计标准（Apple Liquid Glass 风格）
- **材质与层次**：使用多层半透明磨砂玻璃（`backdrop-filter: blur(...)`）、细腻的高光内描边和柔和阴影区分层级；背景配合克制的光影渐变体现通透感，同时确保文字与背景的对比度清晰可读。
- **控件与排版**：采用悬浮胶囊状（pill）工具栏/导航、大圆角容器、克制的图标与留白；刻意避开千篇一律的默认模板感（如滥用默认字体或强行紫蓝渐变）。
- **动效与性能**：展开、切换、按压使用 Apple 式弹性物理动效（spring），支持中途打断；只对 `transform` 和 `opacity` 等合成属性做动画，并控制大面积 `backdrop-filter` 数量，避免滚动掉帧。

## 3. 重构 / 改造现有 UI 标准
- **功能无损**：完整保留原有核心功能与业务交互，不破坏已有逻辑。
- **视觉升级**：将导航栏、卡片、弹窗等升级为悬浮半透明玻璃质感，补齐细腻边缘高光与深度层次，并优化交互时的弹性过渡动画。
- **文本瘦身**：不要往页面新增多余副标题、解释性小字或引导废话；若原界面本身存在冗余说明文字堆砌，重构时顺手精简掉。

## 4. 代码注释克制（禁止流水账注释）
- 禁止编写复述代码字面意思的注释（例如 `// 渲染导航栏`、`// 初始化状态`、`// 步骤 1/2/3`、`<!-- === Section === -->`）。
- 重构时保留项目原有的有效注释，不要新增“修改说明式”废话注释；仅在存在非直觉的设计原因、特殊 `z-index` 层级、兼容性处理或性能权衡时，用简短一两句话说明“为什么这样写”。
