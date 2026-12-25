## Why

[上轮简验](../2026-12-25-ground-metric-maintenance/verification.md)的模型收到多次公式常量类型错误，仍反复传入 JSON 数字。工具声明没有示例，预检摘要重复列出条件分支错误，难以直接纠正。

## What Changes

- 在助手预检和提案工具中说明复合公式输入与数字字符串，给出合法常量示例。
- 为错误的数字常量提供准确的预检反馈，精简摘要，保留结构化诊断。
- 调整指标技能，区分数值尺度与展示，明确最小纠正方式。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 增补公式参数与预检诊断要求。
- `managed-assistant-skills` 补充常量及展示换算指引。

## Impact

限插件工具、默认技能和回归用例。沿用 DSH、现有领域 Schema、输入类型和审批流程。单独验证 Web 可用范围。
