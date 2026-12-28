## Why
本机 KaggleDBQA 汇总逐题扫描中，重复检查六个公共上级目录耗时近半。切换范围和复核进展还会重复扫描。

## What Changes
- 收窄只读报告的重复路径检查，按执行有限并行。
- 切换范围时先显示同一汇总内已核验的摘要，再重新读取。仅复核进度变化时按执行更新。
- 保持在线复核和原存储不变，隔离构建和测速。

## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `evaluation-web` 规定报告复用、重新核验及局部更新行为。

## Impact
评测读取器、报告 Worker、工作台和相邻测试。无数据迁移。
