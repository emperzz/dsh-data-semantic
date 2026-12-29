## MODIFIED Requirements

### Requirement: 助手按知识对象追溯变更和证据

`list_knowledge_changes` 传 status=all 时 SHALL 要求 `kind` 和 `document_id`，只读返回资产、字段、指标或领域卡的工作台对象历史。沿用开放变更的排序、分页和游标失效规则。每项保留变更 ID、原主文档、操作、状态、创建时间、可用的理由摘要与来源会话，并用 `evidence_sources` 列出该变更去重后的证据类型。完整证据仍由 `get_knowledge_change` 按变更 ID 读取。

#### Scenario: 新会话仅知道对象 ID

- **WHEN** 新会话查询已有变更的对象
- **THEN** 即使开放变更为空，也能从历史摘要找到已应用的变更，通过详情读取原有 `query_log` 的 `query_ref`、实际查询参数、可见结果和已有说明，无需访问来源会话
- **AND** 查询不改写对象、变更或审批状态，不授予在新会话中提交旧查询引用的权限

#### Scenario: 联合建档和身份变化

- **WHEN** 查询联合建档的字段或指标、改名资产或血缘参与者
- **THEN** 返回与 `listDocumentHistory` 归属一致的记录，保留整包证据的范围，不把已移除的草稿或仅被引用的依赖当作获批成员

#### Scenario: 历史分页和读取失败

- **WHEN** 助手续查历史、查询无历史的对象或遇到损坏的目录记录
- **THEN** 目录不变时分页不重不漏，失效游标提示重查，无记录返回空页，读取失败保留诊断
