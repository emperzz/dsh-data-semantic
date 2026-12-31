## Why

维护草稿和评测上下文将明确的业务说明也限定为查证线索，可能让助手忽略可用依据。C 材料预检还会因普通英文说明含有 evidence 而拒绝整个知识目录。

## What Changes

- 调整两套评测实例共用的可编辑任务和评测专用上下文，区分业务说明、参考 SQL 与执行授权。
- 收窄 C 材料中的提示标记检测，保留现有原文比对。
- 仅做定向回归和已有知识的只读材料预检，不修改通用技能、历史知识、提案或审批流程，不发起维护或评测。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `evaluation-environment` 说明维护依据的使用与适用范围。
- `evaluation-offline` 区分普通英文用词和明确的提示标记。

## Impact

涉及 semantic-fullpage 的草稿与系统上下文、semantic-eval 的 C 材料检查和相邻测试。无需迁移实例、会话或评测结果。
