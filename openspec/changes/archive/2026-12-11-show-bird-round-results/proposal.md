## Why

Web 端目前使用选中批次的准确率。题集拆分执行时，操作者无法直接查看整套题的正式成绩。

## What Changes

- 展示最近完成的完整评测、历史结果和当前轮进度。
- 对属于同一轮次的正式判分跨批次合计，提供批次及逐题入口。
- 可核实题集覆盖的独立批次作为单批完整评测展示。

## Capabilities

### New Capabilities

### Modified Capabilities

- `bird-web-evaluation` 提供完整评测结果及批次下钻。

## Impact

涉及评测宿主只读接口、批次计划的兼容字段、报告指标与工作台评测页。
