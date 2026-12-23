## Why

[第一阶段测量](../2026-12-23-compact-maintenance-receipts/verification.md)中，20 列联合建档的预检回显与再次提交各需约 1,550 token。重复生成还会抄错 ID、遗漏成员或改变绑定。第四阶段让助手只编写一次候选，仍在正式提交时核实依据和授权。

## What Changes

- 成功预检提供本执行会话专用的 `candidate_ref`、目标、分配的 ID 和必要诊断，完整候选按需返回。
- 原单项、联合建档与独立批次工具接受引用，另给理由、证据、必要的目标与重试键。保留直接提交。
- 主助手和建设子助手各自查证与提交。恢复候选后复用领域规则、建设范围守卫和提交内核实。
- 不涉及进度管理、Todo、调度、并行建设、历史迁移或部署。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 增加成功预检引用与必要的 ID 映射。
- `batch-proposals-and-auto-review` 按引用受理、绑定批次条目和恢复。
- `semantic-workbench` 约束子会话引用与实际提交范围。
- `managed-assistant-skills` 更新主助手和建设助手的预检、提交与重查指引。

## Impact

涉及 DSH 工具参数、原生会话事件读取、受管提案与批次重试、预设和技能。无需新增服务、用户配置或模型调用。用隔离环境和合成资料对照参数、回执与落盘结果。
