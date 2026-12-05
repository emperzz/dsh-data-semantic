## Why

每次启用自动审批都要输入资产 ID 和修改维度，空目录中的创建提案始终需要人工批准。恢复 Myceloom 以工作台为单位的助手提案自动审批体验。

## What Changes

- 所有者在「变更」页保存一个全局开关，默认关闭，即时生效。
- 助手新提交的资产、字段、领域卡和指标创建与更新、独立批次条目及联合建档，统一尝试自动审批。
- 复用各工作流的校验、审阅记录和结算恢复，并反馈实际状态与诊断。
- 已保存的有限策略以关闭状态读取，由所有者重新启用全局审批。

## Capabilities

### Modified Capabilities

- `batch-proposals-and-auto-review`：扩大所有者策略范围和实际状态反馈。
- `metric-proposal-review`：独立指标可由所有者策略批准。
- `asset-update-review`：定向列更新复用审批预检和基线。
- `asset-dependency-import`：联合包可按所有者策略审批并恢复。

## Impact

影响策略文件和 API、变更契约、领域提交和审阅、DSH 工具回执及全页工作台。
