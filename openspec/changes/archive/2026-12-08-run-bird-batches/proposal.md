## Why

操作者需要用同一评测口径运行一组固定 BIRD 题目，在停止后继续执行，并逐题解释汇总结果。单题入口已建立受限答题和离线评分边界，批次需沿用这套边界。

## What Changes

- 增加固定题号队列、串行执行、逐题尝试记录和断点恢复。
- 为整个批次保留一份可核对的只读候选库快照，以及模型、指令和评分版本。
- 增加离线只读 Dashboard 和基于保存预测的批次重评。

## Capabilities

### New Capabilities

### Modified Capabilities

- `bird-offline-evaluation` 增加批次计划、恢复、重评和操作者 Dashboard。

## Impact

改动位于 `semantic-eval` 的操作者 CLI 和记录层，复用领域 SQLite 与受限 DSH 答题入口。工作台业务导航无需部署评测服务。
