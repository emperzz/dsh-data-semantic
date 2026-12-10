## MODIFIED Requirements

### Requirement: Single-question restricted DSH run

工作台 SHALL 为批次中的每个 `question_id` 运行新的 DSH headless 会话，并使用 DSH 宿主的模型运行时。会话 MUST 收到固定版本的答题指令和单条原始题干。题号、目标库、参考 SQL、evidence、难度及其他题目 MUST 留在答题进程之外。完整 BIRD Dev 运行 SHALL 提供全部 11 个候选数据库快照。模型请求 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。提示词 MUST 说明如何发现候选数据库、查看库结构、执行最终查询并提交。新批次的固定提示词 MUST 要求最终 SQL 的输出只包含题目所问的字段和指标。已有且运行契约仍受支持的批次 SHALL 继续使用所绑定版本的提示词。

#### Scenario: Answer with open database selection

- **WHEN** 操作者请求运行一个有效的 BIRD Dev 题号
- **THEN** 新会话可列举 11 个候选库、自主查看库结构及试查，并引用成功试查来提交 SQL 或主动弃答
- **AND** 第一条模型请求的用户消息只含选中题干，工具只包含答题契约允许的工具

#### Scenario: Project only requested final columns

- **WHEN** 新批次向模型发出首次答题请求
- **THEN** 系统消息指示 Agent 优先检查最可能相关的数据库和表结构，仅按需探查并避免无关的全表统计
- **AND** 最终 SQL 的输出只包含题目所问的字段和指标，辅助字段可用于计算、筛选或排序
- **AND** 提示词指示 Agent 执行最终 SQL，拿到成功的查询引用后直接调用 `submit_answer`

#### Scenario: Confine the answerer to staged content

- **WHEN** 以答题进程身份检查工作区、SQLite 快照和私有材料
- **THEN** 工作区可写，快照可读且只读，原始题集、SQL、CSV 说明、评分文件和普通会话不可读取
- **AND** 答题进程仅能借助宿主转发的 DSH 原生消息流调用所选模型
