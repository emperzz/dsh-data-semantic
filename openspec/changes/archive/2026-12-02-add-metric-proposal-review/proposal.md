## Why

指标 3.0 已能在目录中存储和验证。DSH 会话需要一种可追踪的方式提出独立指标创建与更新，由人工核对定义和依赖后决定是否发布。

## What Changes

- 新增真实 DSH 会话中的独立指标提案工具，提交创建全文或更新维度，附理由和可用证据。
- 工作台可查询、批准、拒绝与继续未结算的指标审批。更新保存完整基线和审批前后像。
- 保留人工指标审计、人工删除约束以及资产联合建档内的指标规则。

## Capabilities

### New Capabilities

- `metric-proposal-review` 定义独立指标提案、冲突检测和恢复。

### Modified Capabilities

- `semantic-workbench` 增加从 DSH 会话提交和从原生侧栏审阅指标的流程。
- `knowledge-storage` 将独立指标提案记录纳入专用写入入口。

## Impact

指标 3.0 契约继续作为定义入口。变更 schema、目录规则、领域仓储、宿主工具、工作台和测试需要扩展。
