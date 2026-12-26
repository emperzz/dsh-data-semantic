## MODIFIED Requirements

### Requirement: Single-question restricted DSH run

工作台 SHALL 为每题新建独立的 DSH headless 会话，通过 DSH 宿主模型运行时调用模型。会话 MUST 只收到本策略固定版本的答题指令和单条用户消息。A、C 仅获原始题干。仅在 BIRD Dev 中，B 可在题干后附上冻结的本题非空 evidence。题号、目标库标识、参考 SQL、难度、其他题目以及 A、C 的 evidence 字段 MUST 留在答题进程之外。A 的模型请求 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。三种策略的 get_sqlite_schema SHALL 支持正式工具的可选 table 参数，只返回 SQLite 结构。B SHALL 仅增加普通 read，凭固定索引读取绑定的候选库文档，文件读取范围限于该只读目录。提示词 MUST 说明如何发现库、查看结构、执行最终查询并提交，要求最终 SQL 只输出题目所问字段和指标。执行 SHALL 使用对应策略的现行指令契约。

#### Scenario: Answer with open database selection

- **WHEN** 操作者请求运行一个有效的 BIRD Dev 题号
- **THEN** 新会话 SHALL 获得全部 11 个候选库的只读快照，可列举候选库、自主查看库结构及试查，并引用成功试查来提交 SQL 或主动弃答
- **AND** A、C 第一条模型请求的用户消息只含选中题干，工具只包含本次答题契约允许的工具

#### Scenario: Project only requested final columns

- **WHEN** 新批次向模型发出首次答题请求
- **THEN** 系统消息指示 Agent 优先检查最可能相关的数据库和表结构，仅按需探查并避免无关的全表统计
- **AND** 最终 SQL 只输出题目所问字段和指标，辅助字段可用于计算、筛选或排序
- **AND** 提示词指示 Agent 执行最终 SQL，获得成功的查询引用后直接调用 submit_answer

#### Scenario: Confine the answerer to staged content

- **WHEN** 以答题进程身份检查工作区、候选快照和私有材料
- **THEN** 工作区可写，数据库快照只读，原始题集、参考 SQL、源 CSV 目录、评分文件和普通会话不可读取。A 无文档挂载和读取工具
- **AND** B 仅可查阅本次运行准备的只读说明资料，C 仅可查阅本题准备的已发布知识，答题进程仅能借助宿主转发的 DSH 原生消息流调用所选模型

#### Scenario: Read optional descriptions without disclosing the target database

- **WHEN** B 依据自主发现的候选库/表/列读取文档，或跳过文档直接查询
- **THEN** 所有候选库遵循相同读取规则，普通 read 可以分段读取，文档给出来源，宿主记录本题所用资料摘要
- **AND** 空结果、空说明、非法标识和读取故障可区分。文档调用不能作为 `query_ref` 提交，SQL 验证、提交和评分规则不变

#### Scenario: 并行题目独立答题

- **WHEN** 同一批次的多道题同时运行
- **THEN** 每个 `question_id` 使用独立会话和答题容器，不能读取其他题目的消息、工具记录或提交
- **AND** 每个会话只获得当前策略允许的资料。BIRD Dev 的每个会话均可使用完整的 11 个候选库

### Requirement: Resume answers and published grades

每次执行 SHALL 按题单顺序领取所选题，在指定上限内并行处理（默认串行）并记录每次尝试的起止、阶段、结果和故障原因。同一执行 MUST 只有一个写进程。存在已发布的预测时，恢复 SHALL 优先补评分且不得重调模型。已有完整评分的题目 SHALL 跳过且只统计一次。宿主或模型故障 SHALL 记录为基础设施失败。操作者 SHALL 能在题目边界停止并从同一执行恢复。

#### Scenario: Stop after one item and resume

- **WHEN** 第一题完成后退出，然后用同一批次继续
- **THEN** 第一题的预测、评分和尝试保持原样，第二题由新会话运行

#### Scenario: Recover across the prediction and score boundaries

- **WHEN** 进程在发布预测后、发布评分前退出
- **THEN** 续跑从保存的预测补评分
- **AND** 已完整生成但尚未公布的评分可直接公布且只出现一次

#### Scenario: Retry a model or host failure

- **WHEN** 某题在产生预测之前遇到模型或宿主故障
- **THEN** 记录一次有故障原因的尝试，后续续跑可以补做且故障不计为答错

#### Scenario: 有空位就补题

- **WHEN** 并行上限大于一，某题先完成而其他题仍在处理
- **THEN** 可立即领取下一题，同时答题和评分的题数合计不超过上限，每题仅领取一次，报告保持题单顺序
- **AND** 各题保留各自的尝试、资料版本、预测和评分，某题收尾或知识更新不使其他题的资料失效

#### Scenario: 并行中的故障

- **WHEN** 某题出现单题失败、模型阻断或执行完整性错误
- **THEN** 单题失败独立记录。模型阻断后停止新答题并允许补评分，发现快照变化等执行完整性错误后停止领取，快照变化时保留已开始题目的失败记录并报告快照不匹配。等待已领取题收尾后才释放写锁
