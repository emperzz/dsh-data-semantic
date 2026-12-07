## Why

资产需要按原名登记 `Free Meal Count (K-12)` 这样的物理列。派生指标需要用一个筛选条件表达字段属于一组离散值。

## What Changes

- 资产列名允许半角圆括号，并沿用相同的粒度列、分区键和列更新引用规则。
- 派生指标支持 `IN`。候选文档、目录和工作台可以校验、维护和展示列表值。

## Capabilities

### New Capabilities

### Modified Capabilities

- `knowledge-contract-validation` 覆盖带括号的物理列名和 `IN` 字面量列表。
- `knowledge-object-workflows` 覆盖派生指标的多值筛选编辑和展示。
- `metric-discovery` 覆盖 `IN` 条件的集合等价判断。

## Impact

影响共享列名 schema、资产模型说明、指标校验和口径匹配，以及工作台的指标表单和预览。已有资产 4.1 和指标 3.0 文档可以继续使用。
