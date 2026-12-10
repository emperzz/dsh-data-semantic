## Why

BIRD 按完整结果行判分。答题 SQL 多返回辅助字段时，所问字段的值即使正确，整行也会被判为不一致。反复执行与题目关系不大的全表统计也会占用答题时限。

## What Changes

- 新批次在答题提示中要求优先检查最可能相关的库和表，避免无关的全表探查。最终 SQL 只返回题目要求的字段和指标，成功执行后直接提交查询引用。
- 提示词升版本，已有批次继续使用创建时记录的提示词。评分规则和提交工具保持现行契约。

## Capabilities

### New Capabilities

### Modified Capabilities

- `bird-offline-evaluation` 增加答题提示中的最终输出列要求。

## Impact

涉及 BIRD 答题提示、提示版本校验及其回归测试。
