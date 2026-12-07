---
name: 资产维护
description: 新建和维护资产时复用逻辑字段与指标，核对粒度并提交变更或联合导入提案。
---
## 新建资产和绑定列

1. 从来源确认数据库、表名、来源系统、物理列及其含义。用 `get_knowledge_schema` 读取资产契约。
2. 用 `resolve_knowledge_fields` 批量查字段，核对定义、单位和候选的歧义。用 `search_knowledge` 和 `get_knowledge` 查指标，核对计算和来源。物理列只填 `field_id` 和 `metric_id` 中的一项，计算输入仍由指标定义引用。
3. 用 `grain_columns` 登记能唯一标识行的完整列组合，并分别记录经来源确认的候选粒度。把只适用于该表的含义写在资产说明和列备注中。
4. 依赖都已存在时使用 `submit_asset_creation`。需要随资产一起新增至少一个字段时，用 `submit_asset_import`，提供完整待导入定义并关联资产和指标引用。可以同时导入新指标，只有字段时传空 metrics 数组。以当前工具参数为准。
5. 维护已有资产前用 `get_knowledge` 读取已发布版本。只提交确认过的改动，用 `validate_knowledge_candidate` 预检后调用 `submit_asset_update`。对受兼容规则约束的变更，以工作台的预检与审核结果为准。
