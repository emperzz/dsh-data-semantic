## Why

BIRD 原生说明和每题 evidence 都是额外文本资料。去掉只提供原生说明的策略后，只需比较基础工具、额外文本和已发布的 Semantic 知识三种条件，减少同一批次的重复评测。

## What Changes

- **BREAKING** 仅保留 A 基础工具、B 额外文本资料、C 本地 Semantic 知识。删除原 B，原 C 改为 B，原 D 改为 C，不接受 D。
- B 可按需读取已冻结的原生说明，随题收到本题非空 evidence。A 和 C 只收到原题。保持现有资料隔离、执行和评分规则。
- 单批和整轮统一采用三种策略，保留逐题提示和查阅诊断，只比较整体策略表现。
- **BREAKING** 旧评测库及旧 B、C 执行不得按新策略读取或续跑。不迁移、不删除原文件。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bird-offline-evaluation` 调整策略绑定、输入和隔离规则。
- `bird-web-evaluation` 调整预检、计划、控制库、报告与配对。
- `evaluation-environment` 校正评测实例入口所列策略。

## Impact

涉及 semantic-eval、semantic-plugin、semantic-fullpage、BIRD 回归与使用指南。旧环境须保留旧运行目录并从空运行目录开始。仅调整 BIRD Dev，不扩展其他数据集的答题评分。
