
## Context

现有全页入口依赖 DSH 主题服务，并用宿主 ThemePresenter 同步设置。自定义工作台颜色集中在 `packages/semantic-plugin/src/workbench.css` 和 `packages/semantic-fullpage/src/shell.css`。完整的阶段排序见[路线图](../../../../docs/workbench-visual-roadmap.md)。

## Goals / Non-Goals

让工作台列表、表单、差异和状态在明暗模式中可辨。业务规则、API 和宿主主题设置保持现有语义。

## Decisions

1. 在工作台 CSS 中把背景、边框、字号、焦点和交互状态映射到 DSH 已有 token。允许工作台局部语义别名，取值来自锁版宿主。原生会话、侧栏和设置继续取其正常样式。
2. 差异用 DSH 的增删色，待审、待结算、已批准、已拒绝用语义状态色并同时显示文字。键盘焦点有独立样式。
3. 明暗切换走现有 ThemePresenter。验收在实际全页 profile 打开资产列表、审批和原生会话，使用同一合成记录采集明暗截图并核对文本、焦点和差异可辨识度。

## Alternatives considered

1. 在 `body` 上注册全局 Myceloom 调色板会改变原生会话和设置，并需要复制锁版宿主深色取值。局部映射可以直接解决工作台的语义与对比问题。
2. 仅靠颜色区分差异和状态会让部分用户失去文字和结构线索。保留状态字样和新增、删除、修改标签。
3. 在缺少主题服务时提供完整备用模式会改变目前宿主注入契约。真实全页入口本身依赖主题服务，验收范围采用已配置的 profile。

## Risks / Trade-offs

宿主更新可能变更 token；命名和计算样式以当前锁版产物为准。显式映射工作台类有利于归属清楚，需要用真实页面防止样式泄漏。

## Migration Plan

先替换样式并改差异、状态语义，再通过浏览器验收。回退样式不涉及目录数据。
