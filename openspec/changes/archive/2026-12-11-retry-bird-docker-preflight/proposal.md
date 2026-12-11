## Why

BIRD 批次可能因一次短暂的 Docker CLI 超时停在题目边界。现有提示将环境检查与卷发布故障合并，操作者无法判断具体失败步骤。

## What Changes

- 对快照准备阶段的两项只读检查各允许一次超时重试。
- 在逐题记录中保存检查诊断，在工作台显示具体失败步骤。

## Capabilities

### Modified Capabilities

- `bird-offline-evaluation` 增加 Docker 快照预检的重试与故障反馈。

## Impact

影响宿主的快照准备、逐题故障记录与批次作业提示。
