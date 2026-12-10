## Why

重复运行同一数据集和模型时，工作台在「评测批次」中显示相同的选项名称，导致操作者难以找到上一批的汇总和逐题结果。

## What Changes

- 用创建时间和批次短号标识工作台批次，方便从最新一批切回历史结果。

## Capabilities

### Modified Capabilities

- `bird-web-evaluation` 验证同一轮次内的多批结果可以分别查看。

## Impact

BIRD 评测页面的批次选择和浏览器回归测试。
