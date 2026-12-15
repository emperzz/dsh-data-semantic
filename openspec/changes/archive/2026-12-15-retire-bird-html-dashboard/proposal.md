## Why

工作台已能查看 BIRD 评测结果、筛选题目并核对证据。用户确认无需另行导出独立 HTML，继续维护第二套展示和对应浏览器测试会增加成本。

## What Changes

- **BREAKING** 移除 `batch-dashboard` 命令及其静态 HTML 生成、样式和专属测试。
- 保留工作台结果页、原有统计口径、离线评分、逐题查询和重评。移除测试对 HTML 导出的依赖。
- 本次不改变轮询策略、评测执行、已有文件和运行目录。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bird-offline-evaluation` 移除独立 HTML 批次报告。
- `bird-web-evaluation` 明确工作台的指标定义和离线命令范围。

## Impact

影响评测 CLI、相关测试和使用说明。调用旧导出命令的脚本需停止该步骤。已生成的 HTML 可继续自行查看。
