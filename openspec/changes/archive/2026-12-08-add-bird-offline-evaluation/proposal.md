## Why

在接入真实 DSH 会话之前，需要先用可复现的预写提交验证开放选库和 SQL 评分。这样可以在离线环境中定位每题的选库和执行结果，并对同一份提交重评。

## What Changes

- 新增 `packages/semantic-eval` 命令行入口，读取完整 BIRD Dev 格式数据，生成仅含题干的答题输入，保存预写提交和逐题结果。
- 按发现 ID 先判选库，再复用领域层的只读边界在同一 SQLite 快照上比较完整结果行集合。
- 记录评分版本及错误归属，支持查询任意已评分题目和从已保存输入重评。
- 本变更交付离线评分。真实 DSH 投题、答题进程隔离、批次调度、续跑和 Dashboard 分别由后续变更处理。

## Capabilities

### New Capabilities

- `bird-offline-evaluation` 提供开放选库的 BIRD Dev 离线运行、逐题评分和重评。

### Modified Capabilities

无。

## Impact

涉及新增 npm 工作区、SQLite 领域层的只读执行与合成数据测试。沿用现有 Node.js 和 SQLite，无新增第三方依赖。
