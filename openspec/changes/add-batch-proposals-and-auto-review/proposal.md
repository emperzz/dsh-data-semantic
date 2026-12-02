## Why

多条独立提案需要逐项反馈及幂等重试。用户也需要明确控制哪些资产更新可以自动审批并回查依据。

## What Changes

- 为独立提案提供带稳定条目键的批量提交和逐项结果。
- 由所有者启用和配置适用范围，自动审批复用真实预检、锁内校验及审计。
- 在工作台显示条目失败、待审和自动应用结果。

## Capabilities

### New Capabilities

- `batch-proposals-and-auto-review` 规定独立批量提案与显式自动审批策略。

### Modified Capabilities

无。

## Impact

DSH 批量提交、策略设置、审批和恢复、审计与状态展示。
