## Why

同一个入口管理 BIRD Dev 和 KaggleDBQA，但命令、文档、测试、运行时标识和部分设置规格仍将共享能力限定在 BIRD，容易让人误判适用范围。

## What Changes

- **BREAKING** 评测启动、测试组、验收开关和新建执行使用的镜像标签改用通用名称。联动更新工作台与独立实例的本机控制接口。
- 将现行 Web 与离线规格、指南、开发索引、共享实现及测试按评测职责命名。保留真实数据集、评分基线、已冻结记录和历史归档。

## Capabilities

### Modified Capabilities

- `evaluation-environment` 由同一个评测入口管理不同数据集。
- `development-tests` 通过统一的评测分组和显式验收开关运行回归。

## Impact

影响本机脚本、插件、页面、容器与开发测试。现行规格目录改为 evaluation-web、evaluation-offline。无知识、批次或数据集迁移。
