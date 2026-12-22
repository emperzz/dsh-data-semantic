## MODIFIED Requirements

### Requirement: Single-question restricted DSH run

工作台 SHALL 为批次执行中的每个 `question_id` 运行新的 DSH headless 会话，通过 DSH 宿主模型运行时调用模型。会话 MUST 只收到本策略固定版本的答题指令和单条用户消息。A、C 仅获原始题干。B 仅可在该题题干后附上冻结的本题非空 evidence。题号、目标库标识、参考 SQL、难度、其他题目以及 A、C 的 evidence 字段 MUST 留在答题进程之外。完整 BIRD Dev 运行 SHALL 提供全部 11 个候选数据库快照。A 的模型请求 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。三种策略的 get_sqlite_schema SHALL 支持正式工具的可选 table 参数，只返回 SQLite 结构。B SHALL 仅增加普通 read，凭固定索引读取绑定的候选库文档，文件读取范围限于该只读目录。提示词 MUST 说明如何发现库、查看结构、执行最终查询并提交，要求最终 SQL 只输出题目所问字段和指标。执行 SHALL 使用对应策略的现行指令契约。

#### Scenario: Answer with open database selection

- **WHEN** 操作者请求运行一个有效的 BIRD Dev 题号
- **THEN** 新会话可列举 11 个候选库、自主查看库结构及试查，并引用成功试查来提交 SQL 或主动弃答
- **AND** A、C 第一条模型请求的用户消息只含选中题干，工具只包含本次答题契约允许的工具

#### Scenario: Project only requested final columns

- **WHEN** 新批次向模型发出首次答题请求
- **THEN** 系统消息指示 Agent 优先检查最可能相关的数据库和表结构，仅按需探查并避免无关的全表统计
- **AND** 最终 SQL 只输出题目所问字段和指标，辅助字段可用于计算、筛选或排序
- **AND** 提示词指示 Agent 执行最终 SQL，获得成功的查询引用后直接调用 submit_answer

#### Scenario: Confine the answerer to staged content

- **WHEN** 以答题进程身份检查工作区、候选快照和私有材料
- **THEN** 工作区可写，数据库快照只读，原始题集、参考 SQL、源 CSV 目录、评分文件和普通会话不可读取。A 无文档挂载和读取工具
- **AND** B 仅可查阅本次执行绑定的只读说明资料，C 仅可查阅绑定的只读知识，答题进程仅能借助宿主转发的 DSH 原生消息流调用所选模型

#### Scenario: Read optional descriptions without disclosing the target database

- **WHEN** B 依据自主发现的候选库/表/列读取文档，或跳过文档直接查询
- **THEN** 所有候选库遵循相同读取规则，普通 read 可以分段读取，文档给出来源，执行绑定资料版本
- **AND** 空结果、空说明、非法标识和读取故障可区分。文档调用不能作为 `query_ref` 提交，SQL 验证、提交和评分规则不变

### Requirement: Publish reproducible BIRD native description versions

宿主 SHALL 从已登记候选库的 database_description 表级 CSV 建立只读资料版本，校验数据库映射，按库、表与物理列关联原文并保留来源。版本 MUST 标识源内容、解析规则、实际可见内容及数据库版本。执行 MUST 冻结文档版本，宿主记录绑定版本。

#### Scenario: Prepare valid and partially covered candidate databases

- **WHEN** CSV 含 BOM、历史编码、引号或多行字段、空说明、空尾列以及缺表列或映射歧义
- **THEN** 可核实的记录绑定到对应物理列并保留原文，覆盖分母取全部候选库、表和物理列。仅有原列名、重复和歧义的记录不计入有效覆盖，异常可查，无可用说明不得启动 B

#### Scenario: Preserve a document version after edits or restart

- **WHEN** 已确认的 B 执行暂停后源 CSV 发生变化，或两个请求同时准备同一版本
- **THEN** 旧执行继续使用冻结内容，新建执行可以使用新版本。确认前变化要求重新预检，并发或中断不发布半成品
- **AND** 已绑定版本缺失或损坏时启动或继续报告诊断且不调用模型，不回退到实时文件或 A

### Requirement: Use a frozen published Semantic catalog for C

C 在基础工具上只能增加 `search_knowledge`、`get_knowledge`、`resolve_knowledge_fields` 和 `match_metric`。C SHALL 沿用基础指令并告知可按需查询已发布定义、核对 SQLite 数据，并以与 A 相同的选库、试查、提交和评分规则答题。每次模型请求 MUST 核对指令、工具和原题。C 不接收题目提示、原生说明、变更或写入工具。

#### Scenario: Freeze only settled definitions

- **WHEN** 对 C 预检或确认
- **THEN** 宿主沿用工作台启动时绑定的实际知识根，校验五个资源目录均存在且未改指向，仅保留正式资产、字段、指标和领域卡，排除领域卡尾部的“依据”段。空目录、目录错误、待结算变更、残留明确题集来源标记不得答题
- **AND** 知识内容与候选库快照共同决定版本，确认时变动须重新预检。禁止按目标库筛选定义

#### Scenario: Reuse the bound version in a new session

- **WHEN** 启动或继续 C 执行
- **THEN** 仅向隔离进程提供绑定版本的只读资料，核对摘要。损坏时阻止新答题，不改用实时知识。已保存预测可独立重评
- **AND** 查询知识的回执无法提交为答案。执行记录绑定的知识版本

### Requirement: KaggleDBQA 原生说明与知识边界

系统 SHALL 复用 A 基础 SQLite 工具，B 仅增加普通 read 以读取冻结文档，C 仅增加查询本实例已发布知识快照的工具。不得构造逐题 evidence。

#### Scenario: 筛选物理说明并绑定快照

- **WHEN** B 预览、发布或读取 KaggleDBQA_tables.json 的资料
- **THEN** 仅保留可用库概览、按原表原列及表索引对齐的列说明和可核实值域，排除通配符、人工替代名、歧义及错误复用的映射
- **AND** 资料或候选库变化使旧预览失效，已冻结版本仍可独立核验

#### Scenario: C 独立使用知识

- **WHEN** 新增 C 执行
- **THEN** 仅从当前实例发布目录冻结资料，空知识时拒绝新增 C，A 和 B 可独立运行
