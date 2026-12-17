## Why

会话答复可以说明本次任务的口径，无法单凭答复认定发言人是业务负责人。领域卡上的负责人也不参与审批或身份核验。

## What Changes

- **BREAKING** 变更证据来源移除 `data_owner` 和 `ticket`，新增 `user` 表示任何与助手交互的用户提供的信息。
- **BREAKING** 移除领域卡 `owner`、可更新键及编辑、展示和审阅入口。
- 更新工具声明、默认技能、合成样例、测试和目录升级说明。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `knowledge-contract-validation` 收窄领域卡属性和变更证据枚举。
- `knowledge-object-workflows` 调整领域卡编辑、提案与展示。
- `managed-assistant-skills` 明确用户陈述、材料和其他来源的分类。

## Impact

涉及共享契约、提案工具、工作台与默认技能。已有旧字段或枚举的知识目录需要升级前检查。保留 DSH 会话、实例所有者权限与审批策略。
