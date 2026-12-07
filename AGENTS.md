# Repository Guidelines

## Project Structure

This workspace starts without source files, tests, assets, or Git history. When
scaffolding LiveStreamingDataMonitoring, use the chosen framework’s layout. If
it leaves the layout open, use `src/` for application code, `tests/` for
automated checks and fixtures, and `assets/` for static files. Keep stream data
collection, metric calculation, and presentation in distinct modules as those
features are introduced.

## Build, Test, and Development Commands

When you add the first runnable component, document the prerequisites and exact
commands in `README.md`. Cover dependency installation, starting the application
locally, and running tests. Include build, formatting, and lint commands when
the toolchain provides them. Specify the working directory for each command
that runs outside the repository root.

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
