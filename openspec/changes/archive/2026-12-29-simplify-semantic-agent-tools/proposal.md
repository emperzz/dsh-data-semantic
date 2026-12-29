## Why

Agent 已经在预检时区分普通创建与联合建档，提交时仍需重复选择入口。字段批查和变更列表也有重复的工具路由。本轮先降低选择成本，再看真实模型的调用、用量与结果。

## What Changes

- **BREAKING** 以 search_knowledge、list_knowledge_changes 和 submit_asset_proposal 替代分散的查询与资产提交入口。移除助手撤回工具，保留领域能力。
- 同步维护、复核、委派和 C 策略的可见范围。不同知识类型的提案、独立批次仍各自提交。
- 不改正在运行的评测、审批、恢复和实例配置。

## Capabilities

### Modified Capabilities
- assistant-knowledge-discovery
- batch-proposals-and-auto-review
- extended-asset-update-review
- managed-assistant-skills
- evaluation-offline

## Impact

工具名称与部分参数变化，旧自定义技能需要核对。持久化变更和已发布知识无需迁移。
