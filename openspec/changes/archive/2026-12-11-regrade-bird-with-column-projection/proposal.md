## Why

模型提交的 SQL 可能仅因调整了输出列顺序，或额外输出辅助列，被 BIRD Dev 的按位置比较记为错误。工作台需要可追溯的离线重评来识别这两种情况。

## What Changes

- 新评测和离线重评使用按列数分支的完整结果比较。
- 通过错题重评作业修正已有预测的历史判定，并保留原版记录以供核对。
- 新评分同时记录原版 BIRD EX。答题提示词沿用现行版本。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bird-offline-evaluation`: 引入有版本的列映射重评比较。
- `bird-web-evaluation`: 工作台离线重评使用并标注列映射口径，支持选定正式错题。

## Impact

影响 SQLite 评分比较、BIRD 新评测、工作台作业与报告。历史记录可原位读取。
