## Why

BIRD 原生说明把检验范围、枚举和计算公式放在 Commonsense evidence 后。维护资料套用了答题筛选，导致维护人员在工作区读不到这些业务依据。

## What Changes

- BIRD 维护与策略 B 共用原生 CSV 说明。维护保留原文，B 在交付前排除明确答案、题干及参考 SQL 抄录。保留资料来源、路径、授权、发布和完整性检查。
- 沿用现有数据源授权重新生成本机 BIRD 文档。保持维护问答、知识、已有评测记录、逐题提示和 KaggleDBQA 行为不变。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `evaluation-environment` 调整维护资料的内容筛选范围。
- `evaluation-offline` 统一 BIRD 维护与答题 Markdown 的生成规则。

## Impact

影响宿主准备维护与 B 答题资料时的说明读取及其回归测试。无新增依赖、配置或容器变更。
