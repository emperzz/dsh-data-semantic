## Why

核对多条变更涉及的业务断言时，逐条取完整审计会反复读取同一目录和未改正文。现状核对没有修改内容、理由与证据。

## What Changes

- 扩展 get_knowledge_change 的批量 review 视图，按 ID 返回修改、依据和审阅状态，标明省略及补查入口。
- 保留 verify 现状比较和单条完整读取。更新复核指引。

## Capabilities

### Modified Capabilities

- `assistant-knowledge-discovery` 变更读取和有界语义复核。
- `managed-assistant-skills` 按需核对批量差异与完整依据。

## Impact

涉及目录只读查询、插件、默认技能和测试。无存储格式、审批、结算、证据绑定或权限变更。
