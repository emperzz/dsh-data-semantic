## MODIFIED Requirements

### Requirement: Single-question restricted DSH run

工作台 SHALL 为批次中的每个 `question_id` 运行新的 DSH headless 会话，并使用 DSH 宿主的模型运行时。会话 MUST 收到固定版本的答题指令和单条原始题干。题号、目标库、参考 SQL、evidence、难度及其他题目 MUST 留在答题进程之外。完整 BIRD Dev 运行 SHALL 提供全部 11 个候选数据库快照。模型请求 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。提示词 MUST 说明如何发现候选数据库、查看库结构、检查结果和提交。

#### Scenario: Answer with open database selection

- **WHEN** 操作者请求运行一个有效的 BIRD Dev 题号
- **THEN** 新会话可列举 11 个候选库、自主查看库结构及试查，并引用成功试查来提交 SQL 或主动弃答
- **AND** 第一条模型请求的用户消息只含选中题干，工具只包含答题契约允许的工具

#### Scenario: Confine the answerer to staged content

- **WHEN** 以答题进程身份检查工作区、SQLite 快照和私有材料
- **THEN** 工作区可写，快照可读且只读，原始题集、SQL、CSV 说明、评分文件和普通会话不可读取
- **AND** 答题进程仅能借助宿主转发的 DSH 原生消息流调用所选模型

### Requirement: Persist and score the selected question

调度器 SHALL 从完成的 headless 运行中按批次协议确认提交并关联操作者选中的题号。它 MUST 使用成功的 `submit_answer` 工具调用作为提交来源。调度器 MUST 校验完整候选集合的路径映射并将发现 ID 转为评分侧 ID。它 SHALL 先保存最终文本、有效提交和运行证据，再调用现有评分器。评分 SHALL 只包含选中的题目，且可通过既有命令查询和重评。运行证据 SHALL 区分模型或宿主故障、无有效提交和正常评分结果。

#### Scenario: Score using different discovery IDs

- **WHEN** 答题进程及评分器在不同路径发现同一组快照，且答题者引用有效查询
- **THEN** 私有答题记录保存原提交及发现映射，评分记录使用对应的评分 ID，且只含所选题

#### Scenario: Distinguish answer and runtime outcomes

- **WHEN** 完成的回答没有成功调用提交工具
- **THEN** 保存终止文本并按无有效提交评分，即使文本中包含合法 JSON
- **WHEN** 答题身份、宿主或模型失败
- **THEN** 写出对应故障证据，且不产生答错分数

### Requirement: Fixed BIRD batch plan

工作台 SHALL 按非空、唯一且有序的有效题号清单创建固定批次。批次 SHALL 保存所选题的操作者元数据、DSH 模型路由和解析后的调用控制、指令原文及版本、答题镜像标识、评分版本，以及完整 11 库快照的可校验绑定。计划 SHALL 含候选库的数据库映射和文件指纹，并引用宿主发布的不可变共享版本。答题、SQL 验证、评分、续跑和离线重评 MUST 使用批次绑定的同一版本。每次答题 MUST 复用既有受限单题契约，启动独立 DSH 会话。批次凭据和报告文件 MUST 留在答题环境之外。

#### Scenario: Plan a fixed selection across databases

- **WHEN** 操作者以两个不同目标库的有效题号创建批次
- **THEN** 计划保留提交顺序和每一道题的目标库，两题共用一份可校验的 11 库快照

#### Scenario: Reject an invalid or changed batch input

- **WHEN** 题号清单为空、重复或超出题集，或者续跑发现快照签名或运行契约不一致
- **THEN** 操作失败且不请求模型

#### Scenario: Consume both supported batch layouts

- **WHEN** 当前评测工具打开自带 11 库快照的历史批次，或打开使用共享快照的新批次
- **THEN** 能读取报告，并用该计划绑定的数据库映射和文件指纹核验离线重评
- **AND** 已发布的批次和结果保留其既有布局和记录

#### Scenario: Reject a missing or modified shared snapshot

- **WHEN** 绑定的共享版本缺失、被篡改，或者其引用越出受信存储边界
- **THEN** 运行和重评拒绝使用该引用，保留先前已发布的批次结果
