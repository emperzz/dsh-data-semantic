## Why

第一阶段已能按位置反查引用。助手核实废弃定义或迁完重复引用后，仍需所有者另行手工删除，原维护会话无法追踪清理决定。

## What Changes

- 仅允许助手用独立批次、同会话完整读取、理由及证据提议删除四类已发布知识。按原权限逐项受理、重放。
- **BREAKING** 已启用的全局自动审批也覆盖新删除提案。关闭时可逐项批准或拒绝。保留完整前像、决定和恢复入口。
- 工作台提示风险、阻断位置和当前状态。回查及维护汇总区分删除与可复用的发布。补充证据不足时的停止规则。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `batch-proposals-and-auto-review` 规定删除输入、重放和全局策略。
- `reference-safe-delete-and-rename` 规定删除提案的审批、阻断、展示与恢复。
- `metric-proposal-review` 限定独立指标的删除入口。
- `assistant-knowledge-discovery` 核验删除决定与现状。
- `semantic-workbench` 区分会话删除与发布。
- `managed-assistant-skills` 约束清理依据和维护顺序。

## Impact

影响变更契约、仓储、DSH 提案与回查工具、审阅页面及内置指引。沿用既有锁、证据校验与引用提取，不增依赖、工具、配置、迁移或级联操作。
