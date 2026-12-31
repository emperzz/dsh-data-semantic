## Why

策略 C 依赖模型先猜出检索词，可能漏掉适用的跨对象约定。工作台已有有界的领域卡目录，答题可以复用。

## What Changes

- 新版 C 从本题已核验的只读资料自动注入领域卡摘要，开放现有只读 list_knowledge 供按需分页盘点，保持原题和评分规则。
- 中继核对目录与本题资料一致。更新 C 提示和独立镜像版本，A、B 行为不变。

## Capabilities

### Modified Capabilities

- `evaluation-offline` 增加 C 的领域卡上下文及请求校验。
- `evaluation-web` 在 C 预检时说明自动提供的摘要范围。

## Impact

涉及通用摘要、评测资料、Headless 入口、答题中继、C 版本和测试。旧 C 计划不能使用新版提示续答，历史结果保持原样。
