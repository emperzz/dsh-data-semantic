## Why

现状核对已能解释连续修订，主会话汇总仍把这类旧版列作未核实，真正的异常难以定位。

## What Changes

- 单列已应用后被连续修订的提交，默认隐藏正常修订，完整视图保留追溯线索。
- 保持回执关联、删除核实、仅回查和分页边界，更新收尾指引。

## Capabilities

### Modified Capabilities

- `semantic-workbench` 主会话维护汇总。

## Impact

仅调整汇总的读取投影、默认技能及测试。无需迁移记录或会话。
