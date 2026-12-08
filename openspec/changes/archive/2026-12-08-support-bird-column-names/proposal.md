## Why

BIRD 的部分物理列名带有百分号或斜杠，资产建档需要保留 SQLite 中登记的原名。

## What Changes

- 扩展共享列名约束，接受半角百分号和斜杠。
- 验证这些列名可用于资产、粒度、分区和列级更新。

## Capabilities

### New Capabilities

### Modified Capabilities

- `knowledge-contract-validation` 覆盖 BIRD 数据源中的物理列名标点。

## Impact

涉及知识契约的公共列名定义、资产模型说明及回归用例。
