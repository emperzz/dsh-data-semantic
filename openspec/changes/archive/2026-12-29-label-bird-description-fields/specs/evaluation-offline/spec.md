## ADDED Requirements

### Requirement: BIRD Markdown 保留说明字段名

维护工作区与 B 组答题的 BIRD 表文档 SHALL 以物理列名为二级标题，依次用 `column_name`、`column_description`、`data_format`、`value_description` 标注筛选后的非空内容，保留原文换行、来源路径及记录号。空白字段不得输出标签。

#### Scenario: 列别名与描述分别缺失

- **WHEN** 两列分别只提供别名和描述，另有多行取值说明或已过滤内容
- **THEN** 两列正文分别以 `column_name: ` 和 `column_description: ` 区分，非空取值说明只标注一次，已过滤内容不占位

#### Scenario: 共用生成器处理 KaggleDBQA

- **WHEN** 从 KaggleDBQA 的 JSON 生成资料
- **THEN** 维持原有库概览、列描述、核实的值域和来源，不增加 BIRD 字段标签
