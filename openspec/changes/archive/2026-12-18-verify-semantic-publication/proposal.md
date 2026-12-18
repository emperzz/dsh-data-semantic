## Why

自动应用后，模型逐条查变更再逐组读对象容易漏查，分次读取也可能遇到并发修改。需要由程序直接核对实际批准并持久化的内容，保留判断业务含义所需的证据。

## What Changes

- 所有助手提交工具在自动应用后提供逐项核实结果。按受理 ID 批量回查，保留单条详情。
- 依据同一份新读目录分开呈现读取、决定与当前内容。保留未知和例外，更新内置指引。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 增加核对视图与共享的落盘比较。
- `batch-proposals-and-auto-review` 补充自动应用后的提交反馈。
- `managed-assistant-skills` 调整默认核实流程。

## Impact

涉及领域查询、工具、内置技能和 Semantic 固定提示。保留审核策略、原提交顺序、审计、恢复及实例覆盖，历史记录无需迁移。
