## Why

BIRD 已使用独立的 DSH 会话答题。现有逐题报告只保留最终文本和部分工具摘要，导致操作者无法查看模型提供的思考和试查结果。

## What Changes

- 将隔离容器内的原生 DSH 会话交给宿主 DSH 保存，并按尝试关联会话 ID。
- 从评测详情打开 DSH 原生「对话」和「轨迹」，移除 BIRD 自建的答题过程展示。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bird-web-evaluation` 增加尝试级别的 DSH 答题过程查看。

## Impact

涉及答题镜像、宿主 DSH 会话存储、评测所有者读接口和工作台入口。现有评测运行数据无需迁移答题过程。
