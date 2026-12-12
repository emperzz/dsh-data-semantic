## MODIFIED Requirements

### Requirement: Single-question restricted DSH run

工作台 SHALL 为批次执行中的每个 `question_id` 运行新的 DSH headless 会话，通过 DSH 宿主模型运行时调用模型。会话 MUST 只收到本策略固定版本的答题指令和单条原始题干。题号、目标库、参考 SQL、evidence、难度及其他题目 MUST 留在答题进程之外。完整 BIRD Dev 运行 SHALL 提供全部 11 个候选数据库快照。A 的模型请求 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。B SHALL 在这四个工具基础上仅增加按候选库和表列读取冻结原生说明的受限工具 `read_database_description`。提示词 MUST 说明如何发现库、查看结构、执行最终查询并提交，要求最终 SQL 只输出题目所问字段和指标。已有且运行契约仍受支持的批次 SHALL 继续使用所绑定版本的提示词。

#### Scenario: Answer with open database selection

- **WHEN** 操作者请求运行一个有效的 BIRD Dev 题号
- **THEN** 新会话可列举 11 个候选库、自主查看库结构及试查，并引用成功试查来提交 SQL 或主动弃答
- **AND** 第一条模型请求的用户消息只含选中题干，工具只包含本次答题契约允许的工具

#### Scenario: Project only requested final columns

- **WHEN** 新批次向模型发出首次答题请求
- **THEN** 系统消息指示 Agent 优先检查最可能相关的数据库和表结构，仅按需探查并避免无关的全表统计
- **AND** 最终 SQL 只输出题目所问字段和指标，辅助字段可用于计算、筛选或排序
- **AND** 提示词指示 Agent 执行最终 SQL，获得成功的查询引用后直接调用 submit_answer

#### Scenario: Confine the answerer to staged content

- **WHEN** 以答题进程身份检查工作区、候选快照和私有材料
- **THEN** 工作区可写，数据库快照只读，原始题集、参考 SQL、源 CSV 目录、评分文件和普通会话不可读取。A 无文档挂载和读取工具
- **AND** B 仅可查阅本次执行绑定的只读说明资料，答题进程仅能借助宿主转发的 DSH 原生消息流调用所选模型

#### Scenario: Read optional descriptions without disclosing the target database

- **WHEN** B 依据自主发现的候选库/表/列读取文档，或跳过文档直接查询
- **THEN** 所有候选库遵循相同读取规则，工具返回有界的原文、来源和版本，提示是否有后续内容
- **AND** 空结果、空说明、非法标识和读取故障可区分。文档调用不能作为 `query_ref` 提交，SQL 验证、提交和评分规则不变

## ADDED Requirements

### Requirement: Publish reproducible BIRD native description versions

宿主 SHALL 从已登记候选库的 database_description 表级 CSV 建立只读资料版本，校验数据库映射，按库、表与物理列关联原文并保留来源。版本 MUST 标识源内容、解析规则、实际可见内容及数据库版本。执行 MUST 冻结文档版本，读取证据可按题及尝试核查。

#### Scenario: Prepare valid and partially covered candidate databases

- **WHEN** CSV 含 BOM、历史编码、引号或多行字段、空说明、空尾列以及缺表列或映射歧义
- **THEN** 可核实的记录绑定到对应物理列并保留原文，覆盖分母取全部候选库、表和物理列。仅有原列名、重复和歧义的记录不计入有效覆盖，异常可查，无可用说明不得启动 B

#### Scenario: Preserve a document version after edits or restart

- **WHEN** 已确认的 B 执行暂停后源 CSV 发生变化，或两个请求同时准备同一版本
- **THEN** 旧执行继续使用冻结内容，新建执行可以使用新版本。确认前变化要求重新预检，并发或中断不发布半成品
- **AND** 已绑定版本缺失或损坏时启动或继续报告诊断且不调用模型，不回退到实时文件或 A
