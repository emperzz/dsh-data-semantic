## Why

字段、领域卡和指标的契约都可读取。除 C4 独立指标提案外，工作台缺少这些对象的日常维护和审查入口。

## What Changes

- 为字段与领域卡提供会话创建、更新提案和人工审批，以及人工新建、更新留痕。
- 为独立指标补齐人工新建、更新与历史，沿用 C4 提案行为。
- 每类对象同时交付工作台目录、详情、表单、审阅和历史，并保留资产引用选择。

## Capabilities

### New Capabilities

- `knowledge-object-workflows` 规定字段、领域卡审批与人工维护。

### Modified Capabilities

无。

## Impact

领域写入和审计、记录契约、DSH 工具及所有者入口、工作台对象页。
