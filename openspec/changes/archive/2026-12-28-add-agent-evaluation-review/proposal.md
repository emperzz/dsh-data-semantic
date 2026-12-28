## Why

同一业务实体的不同表示、错误的参考 SQL 和含糊的统计粒度都会影响对策略 C 业务价值的评价。需要在同题上检验提交对问题和指标的理解。

## What Changes

- **BREAKING** 移除网页与 CLI 离线重评，保留原始评分和中断补评分。
- 新增独立选模的逐题只读 Agent 复核。报告按 EX0、EX1 或复核比较策略。

## Capabilities

### New Capabilities

### Modified Capabilities

- `evaluation-offline` 统一判定并退役重评
- `evaluation-web` 复核作业、历史与报告
- `evaluation-environment` 隔离裁判与答题、知识维护

## Impact

评测包、宿主队列、结果页面及使用说明。保留已发布成绩和共享快照。
