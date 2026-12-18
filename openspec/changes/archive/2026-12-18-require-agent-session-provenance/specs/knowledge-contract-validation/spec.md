## MODIFIED Requirements

### Requirement: 变更记录的宿主来源字段

变更契约 SHALL 要求所有 Agent 记录携带非空白的 `dsh_session_id`，人工记录禁止该字段。候选与目录校验 SHALL 拒绝旧宿主字段 `thread`、`tool_call_id`、`tool_item_index`。

#### Scenario: 缺少会话标识的助手记录被拒绝

- **WHEN** 读取普通资产创建提案或其他助手变更，来源会话标识缺失或为空白
- **THEN** 候选与目录校验报告缺失或无效的会话标识，仓储拒绝受理或读取，不改写记录。有效标识无需在当前宿主仍可访问

#### Scenario: 旧宿主字段被拒绝

- **WHEN** 任一旧宿主字段出现在变更候选或目录中的记录
- **THEN** 候选和目录校验返回可定位诊断，仓储读取该记录失败
