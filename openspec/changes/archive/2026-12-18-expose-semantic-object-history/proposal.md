## Why

新会话往往只知道资产、字段、指标或领域卡的 ID。工作台可以查看对象历史，Semantic 助手却需要先知道变更 ID 才能查阅已发布定义的依据。

## What Changes

- 让助手按对象分页查阅历史摘要，识别包含查询证据的变更。
- 通过已有变更详情读取理由和证据，保留原会话归属及查询引用校验。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 增加从知识对象追溯变更和证据的只读入口。

## Impact

涉及知识查询、Semantic 工具及相邻测试。沿用工作台历史归属规则和 Change 存储，知识文档、审批、工作台页面与实例数据无需迁移。
