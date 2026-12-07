---
name: 领域知识
description: 检索已发布领域卡，核对业务术语、口径、单位和粒度，并维护可复用的业务约定。
---
## 核对业务语义

- 用 `search_knowledge`（`kind: domain`）按术语、表名或业务主题查已发布领域卡，再用 `get_knowledge` 读取命中卡片。需要引用关联卡片时按其 ID 进一步查询。
- 将通用规则留在领域卡，资产或字段中记录特定例外，必要时附领域卡 ID。来源和卡片未覆盖的规则保留为未知，并标明需业务确认的部分。
- 将适用于多个对象的约定整理成 Markdown，通过 `get_knowledge_schema` 核对结构，使用 `submit_domain_proposal` 提交新增或修改。向用户返回提案标识，供工作台审核。
