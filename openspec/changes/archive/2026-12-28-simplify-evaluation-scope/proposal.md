## Why

同一输入按原题单重跑，多轮筛选会混淆汇总范围，分配完毕后继续抽样还会重复创建题单。

## What Changes

- **BREAKING** 每组输入只允许一份抽样分配。移除下一轮、历史选择和相应接口，不迁移历史多轮。
- 批次选择默认汇总，独立固定批次隔离，重评只选范围内策略。

## Capabilities

### Modified Capabilities

- evaluation-web 统一抽样和结果范围。
- evaluation-environment 更新初始化提示。

## Impact

宿主、页面、指南和回归测试。保留原题单重跑、评分、执行与恢复。
