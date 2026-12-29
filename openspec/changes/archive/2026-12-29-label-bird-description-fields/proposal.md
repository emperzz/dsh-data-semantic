## Why

BIRD 省略空白内容后，只有别名和只有描述的列呈现相同，读者无法从段落判断原字段。

## What Changes

- BIRD 维护与 B 组答题共用带原字段名的 Markdown。保留索引、物理列标题和来源。
- **BREAKING** 重新生成 BIRD 维护资料，更新原生答题镜像。无需历史格式兼容或迁移。
- KaggleDBQA 的文档内容与维护授权不变。

## Capabilities

### Modified Capabilities

- `evaluation-offline` 规定 BIRD 表文档的字段标注方式。

## Impact

涉及说明材料生成、维护资料版本和原生答题镜像。A 和 B 共用该镜像。无评分、知识或题集变更。
