## Why

BIRD Dev 离线评分已有可重评的执行结果，但还需要验证真实 DSH 会话能在不接触评分材料的情况下独立选库并提交。

## What Changes

- 提供按 BIRD `question_id` 启动一次受限 DSH headless 答题并评分的命令。
- 记录隔离探针、模型请求工具清单、最终提交、数据库映射和评分结果。

## Capabilities

### New Capabilities

### Modified Capabilities

- `bird-offline-evaluation` 增加受限 DSH 单题答题、结果接续和验收场景。

## Impact

变更位于 `semantic-eval`，复用 SQLite 领域服务、原生 DSH 工具定义和既有评分记录。运行入口需要 Linux 容器引擎和模型服务凭据。多题调度、断点续跑和 Dashboard 留待后续变更。
