## Why

DSH 将建设委派作为 user 消息交给子会话。已有两条自动发布的变更把主会话规划的范围登记为用户确认，尽管交接没有提供 confirmed_facts。

## What Changes

- 建设子会话新增提案时，只有当前有效委派含非空 confirmed_facts 才能使用 user 证据。缺少确认时指出证据位置和处理办法。
- 保持联合建档的整体性、独立条目的隔离、已受理请求的重放和原有授权检查。明确交接、用户说明、查阅材料与推断的区别。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `batch-proposals-and-auto-review` 限定建设子会话提交用户证据的条件和重试行为。
- `managed-assistant-skills` 明确委派双方对确认范围和证据来源的处理。

## Impact

影响工作台委派、提案受理、默认提示与相邻测试。沿用现有交接字段、证据格式、审批和审计，保留主会话与其他来源的现有行为。无实例迁移。
