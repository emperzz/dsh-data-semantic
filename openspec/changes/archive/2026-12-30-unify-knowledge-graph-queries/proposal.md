## Why

当前查询只能从资产和指标沿部分引用读取完整定义。反查字段依赖检索的有限绑定，无法穷举引用，且查询与人工删除各自判断引用位置。维护与复核需要能按同一规则核实关联范围，并按需取得完整口径。

## What Changes

- 统一四类已发布知识的结构化直接引用与人工删除引用保护，保留人工操作的独立阻断条件。
- **BREAKING** `get_knowledge` 以 `references`、`referenced_by` 取代 `bindings`、`dependencies`。支持双向逐层或递归读取、摘要与全文，按稳定身份去重并保留每处引用位置。
- 迁移预设、默认技能、会话工具和 SQL 评测 C，更新测试与手册。仅完整有效读取可用于同会话更新。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 支持四类根的双向查询、视图、分页、异常与读取基线。
- `reference-safe-delete-and-rename` 明确已发布直接引用与查询结果的一致性。
- `semantic-workbench` 更新首轮读取指引。
- `managed-assistant-skills` 区分核对绑定、查影响和核实完整口径。
- `evaluation-offline` 同步 C 读取协议、提示与镜像版本。

## Impact

涉及 semantic-core、semantic-plugin、semantic-fullpage 和 semantic-eval。无新增存储、依赖或知识格式迁移。不改实例、历史归档、审批策略或 Agent 提交能力。
