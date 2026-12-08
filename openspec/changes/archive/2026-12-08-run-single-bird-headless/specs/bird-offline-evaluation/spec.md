## ADDED Requirements

### Requirement: Single-question restricted DSH run

操作者 SHALL 按 `question_id` 运行一次新的 DSH headless 会话。会话 MUST 收到固定版本的答题指令和单条原始题干。题号、目标库、参考 SQL、evidence、难度及其他题目 MUST 留在答题进程之外。完整 BIRD Dev 运行 SHALL 提供全部 11 个候选数据库快照，并且每次模型调用 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema` 和 `query_sqlite`。

#### Scenario: Answer with open database selection

- **WHEN** 操作者请求运行一个有效的 BIRD Dev 题号
- **THEN** 新会话可列举 11 个候选库、自主查看库结构及试查，并用发现 ID 提交 SQL 或主动弃答
- **AND** 第一条模型请求的用户消息只含选中题干，模型请求实际声明的工具只有三个 SQLite 工具

#### Scenario: Confine the answerer to staged content

- **WHEN** 以答题进程身份检查工作区、SQLite 快照和私有材料
- **THEN** 工作区可写，快照可读且只读，原始题集、SQL、CSV 说明、评分文件和普通会话不可读取
- **AND** 答题进程仅能借助调度器调用配置的模型服务

### Requirement: Persist and score the selected question

调度器 SHALL 从完成的 headless 终止事件解析既有提交契约，并关联操作者选中的题号。它 MUST 校验完整候选集合的路径映射并将发现 ID 转为评分侧 ID。它 SHALL 先保存最终文本、可解析提交和运行证据，再调用现有评分器。评分 SHALL 只包含选中的题目，且可通过既有命令查询和重评。运行证据 SHALL 区分模型或宿主故障、无有效提交和正常评分结果。

#### Scenario: Score using different discovery IDs

- **WHEN** 答题进程及评分器在不同路径发现同一组快照，且答题者提交有效的发现 ID 和 SQL
- **THEN** 私有答题记录保存原提交及发现映射，评分记录使用对应的评分 ID，且只含所选题

#### Scenario: Distinguish answer and runtime outcomes

- **WHEN** 完成的回答不符合提交契约
- **THEN** 保存终止文本并按无有效提交评分
- **WHEN** 答题身份、宿主或模型失败
- **THEN** 写出对应故障证据，且不产生答错分数
