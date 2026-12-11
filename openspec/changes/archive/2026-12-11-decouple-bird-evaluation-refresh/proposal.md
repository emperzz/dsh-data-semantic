## Why

展开题目会重新读取批次列表和完整报告，100 题批次的报告读取会延迟详情。评测设置打开后，隐藏的报告仍会占用宿主资源。

## What Changes

- 分开刷新 BIRD 批次列表、报告和题目详情。
- 根据评测视图是否可见控制轮询。返回评测时立即取数。

## Capabilities

### Modified Capabilities

- `bird-web-evaluation`：独立读取题目并控制报告轮询。

## Impact

涉及语义全页插件的评测界面及隔离 DSH 浏览器验收。
