## Why

Agent 可以知道查询预览是否截断，但无法得知触发的是行数还是体积上限。返回实际行数和截断原因，可以让 Agent 判断空结果的含义并选择下一次查询。

## What Changes

- 为成功的 SQLite 查询预览提供实际返回行数和截断原因，继续提供是否截断的标志。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `sqlite-data-source` 增加查询预览元数据契约。

## Impact

SQLite 领域查询结果及其工作台、DSH 和 BIRD 调用入口。
