## Why

受限 DSH 评测目前按最终 JSON 的结构接收预测。Agent 可能提交未经试跑的 SQL，或在缺少求解所需的数据时猜测 SQL。

## What Changes

- 明确 Agent 可以在检查数据后用既有的 `abstain` 提交报告无结果。
- 单题和批次只发布有对应成功试查、且在所选只读快照上完整执行成功的 SQL。
- 保留验证未通过的答题证据，供操作者诊断。

## Capabilities

### Modified Capabilities

- `bird-offline-evaluation`

## Impact

答题指令升版。历史运行保留原有预测和重评能力，批次续跑沿用指令版本核对规则。
