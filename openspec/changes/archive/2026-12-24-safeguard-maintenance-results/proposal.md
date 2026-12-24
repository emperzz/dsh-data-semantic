## Why

普通更新受理时才建立完整基线，可能用旧读数覆盖并发发布。会话复核可能把错配的批次回执当作成功，目录契约错误也会淹没有效的排查信息。这三处都会让助手误判本轮维护结果。

## What Changes

- **BREAKING** 助手普通更新与对应预检须提供补丁各维度的读取原值，冲突停止该项并指引重读重算。
- 主会话和建设交接保留可确证的批次关联错配，汇总分别说明请求关系与实际落盘状态。
- 目录校验失败时汇总独立记录和问题，保留有限定位样例，不影响独立的评测历史读取。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `batch-proposals-and-auto-review` 约束读取到受理的并发窗口及原请求重放。
- `assistant-knowledge-discovery` 明确预检原值和目录失败诊断。
- `semantic-workbench` 补齐主会话与建设回执的核实边界。
- `managed-assistant-skills` 对齐原值提交和冲突处理指引。

## Impact

涉及语义核心提案和目录读取、插件工具、DSH 原生回执、预设及相邻测试。保留现行知识和变更契约，不新增依赖、启动扫描、历史兼容或数据迁移。分页性能、委派策略与技能收敛另议。
