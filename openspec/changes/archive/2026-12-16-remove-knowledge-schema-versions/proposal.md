## Why

每类知识只接受一种文档结构。要求助手和页面重复填写固定版本，已经造成正确的指标和字段被拒绝。

## What Changes

- **BREAKING** 从知识文档、变更、模型清单、契约查询和工作台移除固定版本字段及相应代码。
- 继续严格校验文档、提案与快照，不改写既有目录。升级边界见设计。
- 保留自动审批策略版本、并发检查、业务来源版本和评测协议。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `knowledge-contract-validation` 移除版本约束，保留结构和目录校验。
- `assistant-knowledge-discovery` 返回结构、约束与示例。
- `knowledge-object-workflows` 人工维护按文档种类构造对象。
- `metric-proposal-review` 指标创建按现行结构受理。
- `managed-assistant-skills` 移除领域卡、字段及联合建档的版本指引。

## Impact

涉及核心契约、仓储、宿主工具、技能、页面和样例。使用空目录验收。指标技能的完整新建流程在配套的提案工具变更中定义。
