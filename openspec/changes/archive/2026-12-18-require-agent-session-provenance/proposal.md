## Why

旧知识与相关会话清理后，普通资产创建仍允许省略来源会话。该例外使来源无法追溯，也让缺失会话的自动决定跳过受管策略的结构要求。

## What Changes

- **BREAKING** 所有助手变更均要求非空 DSH 来源会话。收紧资产创建入口和存储契约，移除提案详情中未记录会话的兼容展示。
- 本次同时修订了[查询证据契约](../2026-12-18-bind-semantic-query-evidence/specs/knowledge-contract-validation/spec.md)，不再接受缺少引用的旧查询证据。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `knowledge-contract-validation` 统一助手变更来源校验。
- `semantic-workbench` 新资产提案始终记录真实来源。

## Impact

旧目录中缺少这些信息的记录不再可读。保留人工记录、正常历史、审批权限与恢复行为。不改写外部目录或历史归档。
