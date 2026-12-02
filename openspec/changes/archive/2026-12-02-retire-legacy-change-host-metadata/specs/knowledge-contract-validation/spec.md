## ADDED Requirements

### Requirement: 变更记录的宿主来源字段

变更 1.0 契约 SHALL 允许 Agent 记录携带非空 `dsh_session_id`，并接受未带此字段的记录。候选与目录校验 SHALL 拒绝旧宿主字段 `thread`、`tool_call_id`、`tool_item_index`。

#### Scenario: 阶段 3A 和 3B 的记录继续可用

- **WHEN** 读取阶段 3A 无会话标识记录与阶段 3B 有 DSH 会话标识记录
- **THEN** 两份记录均通过校验，可查询且原始 YAML 无需迁移

#### Scenario: 旧宿主字段被拒绝

- **WHEN** 任一旧宿主字段出现在变更候选或目录中的记录
- **THEN** 候选和目录校验返回可定位诊断，经通用仓储尝试创建不落盘
