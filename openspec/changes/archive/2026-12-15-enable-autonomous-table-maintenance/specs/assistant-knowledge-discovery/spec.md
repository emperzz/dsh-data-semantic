## ADDED Requirements

### Requirement: 按标识读取待结算变更

变更详情 SHALL 只读返回合法 applying 记录和未结算诊断，保留其他读取错误。

#### Scenario: 中断后回查

- **WHEN** 审批落下意图后中断，助手按 ID 查询
- **THEN** 返回 applying、已保存快照和 CHANGE_NOT_SETTLED，目录校验仍报警，待审列表不将其当作 pending

#### Scenario: 记录损坏或重复

- **WHEN** 目标记录损坏或 ID 重复
- **THEN** 读取仍报错，不写入或尝试恢复

#### Scenario: 血缘挂载中断后按成员回查

- **WHEN** 血缘挂载只写入部分成员，助手按变更 ID 查询
- **THEN** 返回 applying、成员快照和未结算诊断，成员发生冲突时同时返回恢复诊断。读取不要求顶层资产快照，也不继续写入
