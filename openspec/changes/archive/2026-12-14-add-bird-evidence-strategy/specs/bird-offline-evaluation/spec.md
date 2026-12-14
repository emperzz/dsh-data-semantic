## MODIFIED Requirements

### Requirement: BIRD Dev inputs and database discovery

评测器 SHALL 读取 BIRD Dev JSON 数组，校验题目标识唯一并保留原顺序。默认导出的答题输入 SHALL 每项仅含 `question`。`question_id`、`db_id`、`SQL`、`evidence`、`difficulty` SHALL 保存在独立的私有评分元数据中。数据库 SHALL 由领域层递归发现。相对路径 `<db_id>/<db_id>.sqlite` 映射到对应 BIRD `db_id`，评分以发现 ID 为提交标识。

#### Scenario: Prepare original Dev rows for an answerer

- **WHEN** 操作者生成包含评分字段的 BIRD Dev 数据的答题输入
- **THEN** 答题输入按原顺序提供题干，且每项只包含 `question`

#### Scenario: Select from discovered databases

- **WHEN** 数据库根目录含多个符合 BIRD 布局的 SQLite 文件
- **THEN** 操作者能获取每个文件的领域发现 ID 和路径，评分器记录确定的 ID 与 `db_id` 映射

### Requirement: Single-question restricted DSH run

工作台 SHALL 为批次执行中的每个 `question_id` 运行新的 DSH headless 会话，通过 DSH 宿主模型运行时调用模型。会话 MUST 只收到本策略固定版本的答题指令和单条用户消息。A、B 仅获原始题干。C 仅可在该题题干后附上冻结的本题非空 evidence。题号、目标库标识、参考 SQL、难度、其他题目以及 A、B 的 evidence 字段 MUST 留在答题进程之外。完整 BIRD Dev 运行 SHALL 提供全部 11 个候选数据库快照。A 的模型请求 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。B 和 C SHALL 在这四个工具基础上仅增加按候选库和表列读取冻结原生说明的受限工具 `read_database_description`。提示词 MUST 说明如何发现库、查看结构、执行最终查询并提交，要求最终 SQL 只输出题目所问字段和指标。执行 SHALL 使用对应策略的现行指令契约。

#### Scenario: Answer with open database selection

- **WHEN** 操作者请求运行一个有效的 BIRD Dev 题号
- **THEN** 新会话可列举 11 个候选库、自主查看库结构及试查，并引用成功试查来提交 SQL 或主动弃答
- **AND** A、B 第一条模型请求的用户消息只含选中题干，工具只包含本次答题契约允许的工具

#### Scenario: Project only requested final columns

- **WHEN** 新批次向模型发出首次答题请求
- **THEN** 系统消息指示 Agent 优先检查最可能相关的数据库和表结构，仅按需探查并避免无关的全表统计
- **AND** 最终 SQL 只输出题目所问字段和指标，辅助字段可用于计算、筛选或排序
- **AND** 提示词指示 Agent 执行最终 SQL，获得成功的查询引用后直接调用 submit_answer

#### Scenario: Confine the answerer to staged content

- **WHEN** 以答题进程身份检查工作区、候选快照和私有材料
- **THEN** 工作区可写，数据库快照只读，原始题集、参考 SQL、源 CSV 目录、评分文件和普通会话不可读取。A 无文档挂载和读取工具
- **AND** B 和 C 仅可查阅本次执行绑定的只读说明资料，答题进程仅能借助宿主转发的 DSH 原生消息流调用所选模型

#### Scenario: Read optional descriptions without disclosing the target database

- **WHEN** B 或 C 依据自主发现的候选库/表/列读取文档，或跳过文档直接查询
- **THEN** 所有候选库遵循相同读取规则，工具返回有界的原文、来源和版本，提示是否有后续内容
- **AND** 空结果、空说明、非法标识和读取故障可区分。文档调用不能作为 `query_ref` 提交，SQL 验证、提交和评分规则不变

### Requirement: Resolve an explicit built-in BIRD execution contract

准备执行 MUST 以显式选定的内置策略解析指令版本、允许工具和资料要求，并将实际策略绑定到冻结题单和独立执行。不能仅凭资料是否存在推断策略。读取和续跑 SHALL 核对策略对应的资料与运行契约，保留现行 A 和 B 的提示词、隔离和模型输入边界。

#### Scenario: Reject an incompatible binding

- **WHEN** 准备执行时策略未知、缺失必需资料、基础工具策略携带说明版本，或续跑时指令与选定策略不符
- **THEN** 拒绝发布或请求答题，不回退其他策略。已保存预测仍按原有补评和独立重评规则处理

#### Scenario: Share inputs without sharing attempts

- **WHEN** 受限契约用于同一现行冻结题单上的不同内置策略
- **THEN** 各策略复用原顺序、题干、私有判分输入与共享快照，独立保存尝试、预测及评分。模型只接收该契约允许的指令、工具上下文和本题用户消息

## ADDED Requirements

### Requirement: Bind question evidence to C alone

C SHALL 使用独立版本、与 B 相同的系统指令和原生说明工具。每次答题 MUST 只从本批已核验的冻结题目生成用户消息，逐次核对消息和工具，保留可核查的输入类型。评分、重评、SQL 验证和基础题干不变。

#### Scenario: Supply just the selected hint

- **WHEN** C 运行或续答有非空提示的题
- **THEN** 单条用户消息按 Question、Evidence 两段提供原题与提示原文，不能混入同批其他提示、评分记录或运行诊断
- **AND** 更换提示、冒用 B 版本或改变工具集合的请求被拒绝。含提示的请求不标为纯题干

#### Scenario: Keep blank evidence identical to the original question

- **WHEN** 本题 evidence 为空或全空白
- **THEN** C 收到与 B 相同的原题，保留 C 的绑定、作答与独立判分，不添加空标题或默认提示
