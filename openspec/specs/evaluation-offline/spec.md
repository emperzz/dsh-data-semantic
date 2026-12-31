# evaluation-offline Specification

## Purpose

评估各数据集的开放选库与 SQL 执行准确率，支持独立离线评分和基于冻结题单的策略执行，保留可查询的逐题成绩，并为受管执行提供基于原快照的业务复核。
## Requirements

批次准确率的分子、分母及零分母显示规则见[工作台报告指标](../evaluation-web/spec.md#requirement-display-current-evaluation-progress-and-question-diagnostics)。

### Requirement: Dataset inputs and database discovery

评测器 SHALL 校验题目标识唯一并保留数据集规定的顺序。默认导出的答题输入 SHALL 每项仅含 `question`。`question_id`、`db_id`、`SQL`、`evidence`、`difficulty` SHALL 保存在独立的私有评分元数据中。BIRD Dev 输入为 JSON 数组，缺失或 null 的 evidence SHALL 视为空字符串。KaggleDBQA 的题号、来源和划分见[完整题集与私有评分](#requirement-kaggledbqa-完整题集与私有评分)。数据库 SHALL 由领域层递归发现。相对路径 `<db_id>/<db_id>.sqlite` 映射到对应的 `db_id`，评分以发现 ID 为提交标识。

#### Scenario: Prepare original Dev rows for an answerer

- **WHEN** 操作者生成包含评分字段的 BIRD Dev 数据的答题输入
- **THEN** 答题输入按原顺序提供题干，且每项只包含 `question`

#### Scenario: Select from discovered databases

- **WHEN** 数据库根目录含多个按上述路径存放的 SQLite 文件
- **THEN** 操作者能获取每个文件的领域发现 ID 和路径，评分器记录确定的 ID 与 `db_id` 映射

### Requirement: Final submission and database selection

预测文件 SHALL 为以 `question_id` 为键的 JSON 对象。每题最终提交 MUST 是 `{ "database_id": "…", "sql": "…" }` 或 `{ "abstain": true }`。缺失条目、无效条目、主动弃答、未知发现 ID、已发现但选错目标库分别记录为 `missing_submission`、`invalid_submission`、`abstained`、`unknown_database`、`wrong_database`，计 `ex: 0`。评分器 SHALL 在执行 SQL 前判定选库。若提交的 ID 未发现且该题的目标库也未发现，则归为基础设施故障。

#### Scenario: Wrong database with coincidentally equal results

- **WHEN** 所选数据库与目标数据库不同，即使两个库可以返回相同行
- **THEN** 记录 `wrong_database`，并跳过 SQL 执行

#### Scenario: Incomplete predictions

- **WHEN** 提交包含弃答、无效条目或缺题
- **THEN** 每道题具有可区分的状态，且对应 `ex: 0`

### Requirement: Full execution accuracy

选库正确时评分器 SHALL 复用 SQLite 领域层的只读执行边界，在同一连接和同一稳定快照上执行预测与参考 SQL。EX0 SHALL 遵循原版 BIRD Dev 的完整结果行集合相等语义。行顺序、重复次数与列别名不参与比较，列位置、空值、文本、BLOB 和精确数值参与比较，其中相等的整数和浮点数视为同值。EX0 按结果等价性记录为一或零。EX1 按列映射规则产生。交互查询的预览截断 MUST NOT 用于任一判分。

#### Scenario: Compare equivalent and different SQL

- **WHEN** 两条 SQL 的结果只在行顺序或重复次数上有差异
- **THEN** EX0 判定正确
- **WHEN** 交换一行中两个不同值的列位置
- **THEN** EX0 判定结果不一致

#### Scenario: Compare beyond the preview

- **WHEN** 两个完整结果有相同的 500 行前缀或相同的交互查询体积前缀，但后续有差异
- **THEN** EX0 判定结果不一致

### Requirement: Execution diagnostics

逐题记录 SHALL 区分 `prediction_sql_error`、`reference_sql_error`、`timeout`、`resource_limit` 和 `infrastructure_error`，并提供故障阶段与诊断。预测 SQL 错误和明确归于预测侧的超时或资源限制 SHALL 记 `ex: 0`。参考 SQL 错误、参考侧超时或资源限制、基础设施故障 SHALL 记 `ex: null`。

#### Scenario: Identify SQL failure origin

- **WHEN** 已选中目标库的预测或参考 SQL 执行失败
- **THEN** 结果能识别出错一侧并按该侧规则记录 EX

#### Scenario: Interrupt or reject an incomplete comparison

- **WHEN** 查询超时、触及资源预算、SQLite 快照不稳定或读取进程失败
- **THEN** 结果显示对应诊断，且未完成的比较不产生等价结论

### Requirement: Run recording and regrading

每次运行 SHALL 先保存原始预测和包含版本、评分元数据、数据库根目录及发现映射的私有清单，再开始逐题评分。结果 SHALL 包含题目标识、目标和选择的数据库信息、状态、EX 和评分版本，且能按 `question_id` 从命令行查询。独立 CLI MUST 保留首次评分和查询，拒绝旧 regrade 命令。

#### Scenario: 查阅已发布结果

- **WHEN** 原输入已移除，操作者按题号查询已保存的评分
- **THEN** 返回该题记录，查询不重新执行 SQL 或调用模型

### Requirement: Single-question restricted DSH run

工作台 SHALL 为每题新建独立的 DSH headless 会话，通过 DSH 宿主模型运行时调用模型。会话 MUST 只收到本策略固定版本的答题指令和单条用户输入，另允许 C 以独立的 DSH 运行时快照提供本题领域卡摘要。A、C 仅获原始题干。仅在 BIRD Dev 中，B 可在题干后附上冻结的本题非空 evidence。题号、目标库标识、参考 SQL、难度、其他题目以及 A、C 的 evidence 字段 MUST 留在答题进程之外。A 的模型请求 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。三种策略的 get_sqlite_schema SHALL 支持正式工具的可选 table 参数，只返回 SQLite 结构。B SHALL 仅增加普通 read，凭固定索引读取绑定的候选库文档，文件读取范围限于该只读目录。提示词 MUST 说明如何发现库、查看结构、执行最终查询并提交，要求最终 SQL 只输出题目所问字段和指标。执行 SHALL 使用对应策略的现行指令契约。

#### Scenario: Answer with open database selection

- **WHEN** 操作者请求运行一个有效的 BIRD Dev 题号
- **THEN** 新会话 SHALL 获得全部 11 个候选库的只读快照，可列举候选库、自主查看库结构及试查，并引用成功试查来提交 SQL 或主动弃答
- **AND** A、C 第一条模型请求的原始用户输入只含选中题干，工具只包含本次答题契约允许的工具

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

### Requirement: Persist and score the selected question

调度器 SHALL 从完成的 headless 运行中按批次协议确认提交并关联操作者选中的题号。它 MUST 使用成功的 `submit_answer` 工具调用作为提交来源。调度器 MUST 校验完整候选集合的路径映射并将发现 ID 转为评分侧 ID。它 SHALL 先保存最终文本、有效提交和运行证据，再调用现有评分器。评分 SHALL 只包含选中的题目，且可通过既有命令查询。运行证据 SHALL 区分模型或宿主故障、无有效提交和正常评分结果。

#### Scenario: Score using different discovery IDs

- **WHEN** 答题进程及评分器在不同路径发现同一组快照，且答题者引用有效查询
- **THEN** 私有答题记录保存原提交及发现映射，评分记录使用对应的评分 ID，且只含所选题

#### Scenario: Distinguish answer and runtime outcomes

- **WHEN** 完成的回答没有成功调用提交工具
- **THEN** 保存终止文本并按无有效提交评分，即使文本中包含合法 JSON
- **WHEN** 答题身份、宿主或模型失败
- **THEN** 写出对应故障证据，且不产生答错分数

### Requirement: Verify managed answers before publication

受限 DSH 的新协议 SHALL 让 Agent 使用 `submit_answer` 引用成功的 `query_sqlite` 调用，或以 `abstain: true` 弃答。成功试查 SHALL 返回由运行器生成的会话内查询引用。提交工具 MUST 拒绝未知、失败或其他会话的引用，同题只接受首次有效提交，并 SHALL 结束答题。调度器 MUST 从匹配的成功调用取得原样 SQL 和发现 ID。预测发布前 MUST 在所选只读候选库的快照上，按完整评分的执行预算实际执行该 SQL 并完成验证。验证 MUST 独立于参考 SQL 和目标库。验证失败的 SQL MUST NOT 进入预测。原始答题文本和诊断 SHALL 留在私有运行记录。操作者提供的离线预测 SHALL 使用版本化评分规则，并记录 EX0。

#### Scenario: Report that no answer is available

- **WHEN** Agent 检查候选库和数据后调用 `submit_answer` 提交 `abstain: true`
- **THEN** 记录 `abstained`，不要求提交最终 SQL

#### Scenario: Publish an executed SQL submission

- **WHEN** Agent 通过引用提交同一会话的成功试查且引用中的 SQL 在所选快照上完整执行成功
- **THEN** 保存原预测及验证证据，并映射评分 ID 进入现有评分流程
- **AND** 有效的空结果集可以作为正常 SQL 答案评分

#### Scenario: Reject SQL with incomplete execution evidence

- **WHEN** 引用没有成功试查记录，或者完整执行失败，即使试查预览已经返回
- **THEN** 不发布该 SQL，保存诊断并按无有效提交评分
- **AND** 验证阶段遇到宿主故障时记录宿主故障，允许后续恢复且不计答错

#### Scenario: Accept one submission

- **WHEN** Agent 在一个模型响应中请求多次提交
- **THEN** 首次有效提交生效，其余提交不得覆盖或作废已接受的提交

### Requirement: Reuse Docker-local candidate database snapshots

答题器 SHALL 在批次首个待答题前，从该批次绑定的宿主快照验证并发布候选库到 Docker Linux 本地卷。卷 MUST 绑定完整快照的内容标识，同一 Docker daemon 上同版本的题目、批次以及重启后的继续执行 SHALL 复用已发布内容。答题容器 MUST 只读挂载该版本的候选库目录并继续使用既有发现 ID。SQL 验证、评分和复核 SHALL 使用绑定的宿主快照。

#### Scenario: Reuse one published version

- **WHEN** 首个答题容器使用该快照版本，随后同一版本的另一道题或批次在同一 daemon 答题
- **THEN** 首次发布逐库验证内容指纹，后续容器复用同一已发布卷
- **AND** 容器将候选库目录只读挂载到原发现路径，查询使用既有工具预算

#### Scenario: Publish a changed version

- **WHEN** 新批次绑定不同候选库内容版本
- **THEN** 新版本使用独立卷，原批次仍可使用原卷

#### Scenario: Recover interrupted volume publication

- **WHEN** 同一版本的发布请求并发，或前次复制中断，或已发布卷被清理
- **THEN** 答题仅可读取完成且与批次指纹一致的版本，重试可以从宿主快照恢复完整卷
- **AND** 发布失败时不会开始当题的模型调用

### Requirement: Retry timed-out Docker snapshot preflight checks

答题器 SHALL 在快照准备阶段对 `docker info` 与 `docker version` 分别使用 8 秒命令时限，仅在命令超时时短暂等待并重试该命令一次。操作者取消时 MUST 停止等待和重试。

#### Scenario: A transient timeout clears

- **WHEN** 一个只读检查首次超时并在第二次成功
- **THEN** 当前题继续原答题尝试，重试不会重复启动答题会话或调用模型

#### Scenario: A check persistently times out or fails

- **WHEN** 一个检查连续两次超时或以其他执行错误结束
- **THEN** 当前题记录检查步骤、尝试次数、耗时、超时状态与可用退出信息，工作台提示失败步骤并允许继续批次
- **AND** 普通退出错误、daemon 身份不匹配、版本不兼容和快照完整性错误均不触发自动重试

#### Scenario: The host cancels during preflight

- **WHEN** 宿主在检查中或重试等待期间取消当前请求
- **THEN** 答题器终止检查，且不会启动下一次检查或模型调用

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

### Requirement: Versioned column projection equivalence

新评测 SHALL 使用列映射判定。选库正确且两条 SQL 均成功执行时，按 SQLite 返回的列数判断。提交列少于参考列时判定不一致。列数相等时允许整张提交结果统一重排列。提交列更多时允许选取与参考列数相等的一组提交列后重排。每个候选使用固定的一一列映射，按完整行集合比较，沿用原版行顺序、重复次数、列别名和精确值的口径。存在等价候选时判为正确，排除全部候选后才判为不一致。达到资源或时间上限且无法完成比较时 SHALL 给出诊断。

#### Scenario: Compare with a fixed mapping for all rows

- **WHEN** 两边列数相等且统一交换提交列可以使完整行集合相等，或列数更多且存在等价列子集
- **THEN** 列映射判为正确
- **WHEN** 提交缺列，或所有固定的列映射仍有行值或字段配对差异
- **THEN** 列映射判为不一致

#### Scenario: Preserve the BIRD baseline

- **WHEN** 同一预测在 EX0 与列映射判定使用不同的比较规则
- **THEN** 两种判分分别记录，新判定包含专用评分版本。复核须保留原判分和原预测

### Requirement: Prepare current BIRD native descriptions for B

宿主 SHALL 从已登记候选库的 database_description 表级 CSV 准备只读业务文档，校验数据库映射，按库、表与物理列关联原文并保留来源。宿主 MUST 对照冻结的候选库快照，并核对批次完整题集摘要。策略 B 和维护共用同一套 BIRD 说明解析、绑定和 Markdown 生成规则。只从 CSV 填充表说明，保留与逐题提示重合的业务定义。准备 B 的只读资料时，宿主 MUST 排除明确的答案片段、题集题干和参考 SQL 抄录，维护工作区沿用完整的原文。

#### Scenario: B 的说明里排除答案

- **WHEN** CSV 说明中包含明确标记的答案、参考 SQL 或完整抄录的题干和参考 SQL
- **THEN** B 的临时资料和生成的文档均不含这些内容，诊断不回显原文。正常业务说明、取值范围、独立公式和非答案 SQL 示例仍可用
- **AND** B 无权读取维护问答或工作区。逐题提示仍仅按当前题的既有规则传入

#### Scenario: Prepare valid and partially covered candidate databases

- **WHEN** CSV 含 BOM、历史编码、引号或多行字段、空说明、空尾列以及缺表列或映射歧义
- **THEN** 可核实的记录绑定到对应物理列并保留原文，覆盖分母取全部候选库、表和物理列。仅有原列名、重复和歧义的记录不计入有效覆盖，异常可查，无可用说明不得启动 B

#### Scenario: Refresh documents on a new run

- **WHEN** 预检、确认、排队或暂停后受管说明发生有效修订
- **THEN** 在实际答题时按当前资料准备，同一次运行可复用，显式继续时重新准备
- **AND** 当前无有效说明或候选库不匹配时阻止 B 新答题并提示原因，不回退到 A

### Requirement: Freeze batch inputs in the shared snapshot store

工作台 SHALL 按非空、唯一且有序的有效题号清单创建固定批次。批次 SHALL 保存所选题的操作者元数据、登记模型配对以及该数据集完整候选库快照的可校验绑定。工作台新计划 MUST 可在没有执行、策略指令、答题镜像及逐题尝试时发布。执行计划 SHALL 绑定解析后的模型调用控制、指令原文与版本及评分版本，记录创建时的答题镜像标识。批次计划 SHALL 含候选库的数据库映射和文件指纹，并引用宿主发布的不可变共享版本。答题、SQL 验证、评分、续跑和 Agent 复核 MUST 使用批次绑定的同一快照版本。续跑 SHALL 核对当前运行契约，逐题记录实际评分版本。每次答题 MUST 复用既有受限单题契约，启动独立 DSH 会话。批次凭据和报告文件 MUST 留在答题环境之外。

#### Scenario: Plan a fixed selection across databases

- **WHEN** 操作者以两个不同目标库的有效题号创建批次
- **THEN** 计划保留提交顺序和每一道题的目标库，两题共用一份可校验的完整候选库快照，纯计划不得单独答题

#### Scenario: Reject an invalid or changed batch input

- **WHEN** 题号清单为空、重复或超出题集，或者续跑发现快照签名或运行契约不一致
- **THEN** 操作失败且不请求模型

#### Scenario: Require a frozen parent and shared snapshot

- **WHEN** 读取无冻结父批次的独立原执行、自带快照的批次或来源不完整的记录
- **THEN** 拒绝将其用作当前批次或策略执行，不生成替代来源或改写文件

#### Scenario: Reject a missing or modified shared snapshot

- **WHEN** 绑定的共享版本缺失、被篡改，或者其引用越出受信存储边界
- **THEN** 运行和复核拒绝使用该引用，保留先前已发布的批次结果

### Requirement: Bind one answer execution per strategy to a frozen batch

评测器 SHALL 在同一批次上使用相同的有序题号、冻结题干、私有评分输入及可校验的全体候选库快照创建独立执行。每次执行 MUST 绑定所属批次、执行标识、策略、模型与调用控制、提示词和评分版本。创建时的镜像身份仅作记录，续答 MUST 使用当前策略镜像，不得因历史标签或 ID 变化拒绝答题。每题尝试、预测、判分、复核与回放 MUST 可定位到所属执行。A 使用已有四个答题工具。执行 MUST NOT 绑定或恢复历史说明和知识版本。

#### Scenario: Create independent executions in either order

- **WHEN** 冻结批次上任一策略已有预测和正式评分，所有者选择另一策略
- **THEN** 两次题号、顺序、题干、候选映射和快照一致，新执行从未答开始并生成独立尝试
- **AND** 已有执行的产物和复核来源可核查，同批不能重复创建已发布的策略执行

#### Scenario: Resume the selected execution at its own publication boundary

- **WHEN** 所选策略的首题预测已发布、正式评分未发布时进程中断，随后显式继续
- **THEN** 只补该执行的判分，跳过该执行已完成题，其他执行的尝试和得分不参与恢复
- **AND** 绑定快照或运行契约不可验证时显示具体诊断，暂停新的模型调用

### Requirement: Resolve an explicit built-in execution contract

准备执行 MUST 以显式选定的内置策略解析指令版本、允许工具和资料要求，并将实际策略绑定到冻结题单和独立执行。不能仅凭资料是否存在推断策略。读取和续跑 SHALL 核对运行契约，仅新答题依赖对应资料，只支持 A 基础工具、B 额外文本资料和 C 本地 Semantic 知识。

#### Scenario: Reject an incompatible binding

- **WHEN** 准备执行时策略未知、新答题缺少必需资料、临时文件校验失败，或续跑时指令与选定策略不符
- **THEN** 拒绝发布或请求答题，不回退其他策略。已保存预测仍按原有补评和复核规则处理

#### Scenario: Share inputs without sharing attempts

- **WHEN** 受限契约用于同一现行冻结题单上的不同内置策略
- **THEN** 各策略复用原顺序、题干、私有判分输入与共享快照，独立保存尝试、预测及评分。模型只接收该契约允许的指令、工具上下文和本题用户消息

#### Scenario: Reject retired strategy plans

- **WHEN** 直接读取旧格式的冻结题单或执行，包括同名但输入不同的 B 或 C
- **THEN** 不接入现行成绩、不续跑或复核，不改写旧文件

### Requirement: Preserve saved work when a prediction is unavailable

评测器 SHALL 在有正式评分、已有评分尝试或答题尝试已进入评分阶段时保护对应预测。若该预测已无法读取，MUST 阻止再次答题，提示修复原记录。

#### Scenario: Recover a failed scoring attempt without repeating an answer

- **WHEN** 已保存的预测在评分阶段发生故障，随后预测文件暂时丢失
- **THEN** 读取与恢复拒绝把该题视作未答题，修复后使用原预测补评分，模型没有新请求

#### Scenario: Interrupt the first score before any result exists

- **WHEN** 首次答题已持久保存预测，刚进入评分时退出，尚无尝试结束记录、暂存或正式评分，重启前预测文件又变得不可用
- **THEN** 持久证据能识别已保存的预测。单批和跨批执行均不得重答，复原后只补评分。确实在取得预测前中断的尝试仍可显式续答

#### Scenario: Keep the managed execution directory boundary while running

- **WHEN** 受理后题目、尝试或记录路径不再属于原受检执行，或等待答题、评分时写入目标失效
- **THEN** 受影响的执行停止，不沿失效路径读写，不重新发布或覆盖已有成果。恢复真实目录后仍可显式继续

#### Scenario: Check the active attempt and staging directory after an asynchronous operation

- **WHEN** 等待答题或评分期间尝试起始记录消失、有效预测换成另一条 SQL，或暂存评分目录被替换成同名真实目录
- **THEN** 在变化后的记录上不发布结果，不继续答下一题。新保存的预测凭据可核对原提交，未带该凭据的现行批次仍可按已有证据恢复

#### Scenario: Refuse incomplete question restores

- **WHEN** 单题目录回退到空尝试，或已结束的评分目录丢失，但仍有独立预测凭据、抽样判分账或已评分尝试
- **THEN** 单批和跨批执行均不得把该题当成未答或待评重新处理。恢复原目录后只有未完成的题能显式继续

### Requirement: Bind question evidence to B alone

B SHALL 按需查阅原生说明，仅 BIRD Dev 随题提供本题非空 evidence。每次答题 MUST 只从本批已核验的冻结题目生成用户消息，逐次核对消息和工具，保留可核查的输入类型。评分、复核、SQL 验证和基础题干不变。

#### Scenario: Supply just the selected hint

- **WHEN** B 运行或续答有非空提示的题
- **THEN** 单条用户消息按 Question、Evidence 两段提供原题与提示原文，不能混入同批其他提示、评分记录或运行诊断
- **AND** 更换提示、使用仅支持说明的旧版指令或改变工具集合的请求被拒绝。含提示的请求不标为纯题干

#### Scenario: Keep blank evidence identical to the original question

- **WHEN** 本题 evidence 为空或全空白
- **THEN** B 只收到原题，保留 B 的绑定、作答与独立判分，不添加空标题或默认提示

### Requirement: Query current published Semantic knowledge for each C question

C 在基础工具上只能增加 `list_knowledge`、`search_knowledge`、`get_knowledge` 和 `match_metric`。C SHALL 沿用基础指令，按正式业务问答原则优先核实和使用适用的已发布定义，并以与 A 相同的选库、试查、提交和评分规则答题。每次模型请求 MUST 核对指令、工具、原题和本题领域卡目录。C 不接收题目提示、原生说明、变更或写入工具。

#### Scenario: Select only settled definitions

- **WHEN** 对 C 预检、确认或准备新题
- **THEN** 宿主沿用工作台启动时绑定的实际知识根，校验五个资源目录均存在且未改指向，仅保留正式资产、字段、指标和领域卡，排除领域卡尾部的“依据”段。空目录、目录错误、待结算变更、残留明确题集来源标记不得答题
- **AND** 有效的知识发布不使预检失效。禁止按目标库筛选定义

#### Scenario: Keep a consistent view within each question

- **WHEN** 在预检、确认、创建、排队、答题中或暂停后发布新定义
- **THEN** 已开始的题保留同一份只读资料，后续新题使用当时已发布的有效定义。资料受损时阻止新答题，已有预测无需重答
- **AND** 查询知识的回执无法提交为答案。宿主记录本题实际资料摘要

#### Scenario: 从候选库结构定位业务口径

- **WHEN** 模型已定位表或列，需确定业务用法
- **THEN** C 的专用说明与实际参数支持解析字段、按 references 查绑定与计算、按 referenced_by 查使用位置，单看绑定用摘要，核实口径直接用 recursive=true 和 view=full。指引模型核对并复用相关定义，区分明细和汇总，只对无法确定的部分从数据推断
- **AND** 一次未命中、工具失败或冲突不能证明定义不存在。关键歧义无法解决时按已有协议弃答，不强制某一调用序列

#### Scenario: 使用与领域卡目录匹配的 C 版本

- **WHEN** 新建 C 执行或尝试用旧 C 提示续答
- **THEN** 新执行绑定更新后的独立提示和支持领域卡目录的独立版本镜像，旧提示不能混用续答。A/B 工具、提示、资料和评分保持不变

#### Scenario: 首次答题与按需读取

- **WHEN** BIRD Dev 或 KaggleDBQA 的 C 会话开始答题
- **THEN** 在首轮工具调用前按工作台通用领域卡目录规则展示本题只读知识中的可用卡片 ID、标题和摘要，不注入正文、依据或已废弃卡。仅作定位，按需用 get_knowledge 核实，未列全时提示 list_knowledge。无可列项且目录完整时省略目录
- **AND** 同一题的目录与工具读取保持一致，后续新题使用各自的资料。A、B 不附加领域卡目录

#### Scenario: 按需盘点本题知识

- **WHEN** C 需要浏览已发布定义或补查截断的目录
- **THEN** 可用工作台通用工具 list_knowledge 按类型分页盘点本题只读快照，资产可按逻辑库名筛选。工具不提供变更或写入能力，不向 A、B 开放

#### Scenario: 约束答题中继

- **WHEN** C 答题请求缺少应有目录，或消息夹带与本题不符、重复或额外的运行时上下文
- **THEN** 宿主拒绝转发。保持压缩检查和题干校验。仅压缩既有检查点的请求可不带目录，恢复答题须核对本题目录。目录文本不得被当作模板或授权

#### Scenario: C 按业务判断选用知识

- **WHEN** C 需要从已发布知识确定如何解释或计算
- **THEN** C 专用提示按正式业务问答原则说明领域卡、资产、字段和指标各自能支持的判断。指引模型结合影响结论的定义，区分数据现象与适用条件，信息充分时不逐类查阅
- **AND** C 仍按评测协议提交 SQL 或弃答，不引入维护或交互澄清。独立提示版本变化时沿用现有版本隔离，A/B 不变

### Requirement: KaggleDBQA 完整题集与私有评分

系统 SHALL 原位读取固定版本的八个无后缀题集，每题一次，冻结稳定整数题号、文件和记录位置、划分、目标库与 query 参考 SQL。沿用本项目的选库、SQLite EX、列投影和 Agent 复核。MUST NOT 把解析结构 sql 当答案或将 fewshot 用作示例。

#### Scenario: 复用已有安装

- **WHEN** 清单记录 185 道测试题且固定版本文件完整
- **THEN** 评测 272 题，可核对 test 185 和 fewshot 87，重开后题号稳定，原文件与清单不变
- **AND** 题目重复、缺失、划分错配、候选库缺失或预检后输入变化均阻止使用失效输入

#### Scenario: 独立选库和复核

- **WHEN** 受限答题会话处理一题
- **THEN** 各策略均从同一八库快照自主选择，只给原题，隐藏题号、划分、目标库、参考答案、其他题和回放
- **AND** 错库单独判定，复核使用冻结快照和已保存预测，由所有者选择模型

#### Scenario: 大结果题沿用完整行集合比较

- **WHEN** 对固定版本第 42、137、148 题使用参考 SQL 自校验
- **THEN** KaggleDBQA 的提交验证、评分与复核使用同一有界大结果预算，完整执行时得到 EX 1，不截断或跳过题目
- **AND** 预算写入运行契约，超限沿用已有阶段诊断，BIRD Dev 和交互式 SQLite 查询的上限保持不变

### Requirement: KaggleDBQA 原生说明与知识边界

系统 SHALL 复用 A 基础 SQLite 工具，B 仅增加普通 read 以读取本次运行准备的文档，C 仅增加查询本实例当前已发布知识的工具。不得构造逐题 evidence。

#### Scenario: 按物理快照筛选说明

- **WHEN** B 预检或准备读取 KaggleDBQA_tables.json 的资料
- **THEN** 仅保留可用库概览、按原表原列及表索引对齐的列说明和可核实值域，排除通配符、人工替代名、歧义及错误复用的映射
- **AND** 可用说明修订后可继续，候选库不符或无有效说明阻止 B 新答题

#### Scenario: C 独立使用知识

- **WHEN** 新增 C 执行
- **THEN** 仅从当前实例发布目录准备本题资料，空知识时拒绝 C 新答题，A 和 B 可独立运行

### Requirement: 同题小结果复用

预测发布前 SHALL 在所选快照上按原预算独立完成验证。宿主 MAY 把完整验证所得的小结果用于该题同一次连续执行的正式评分。复用 MUST 绑定数据库、快照、原样 SQL 和评分预算，保持EX0、列投影、参考 SQL 检查和超时预算。复用数据仅驻留内存。

#### Scenario: 验证后发布并评分

- **WHEN** 已发布的预测来自同一题刚完成的验证且结果满足复用条件
- **THEN** 评分可复用验证得到的行集合和列数，只执行参考查询，并照常发布判分

#### Scenario: 完整执行或重新评分

- **WHEN** 结果超出复用上限、不能确认函数稳定、绑定不匹配，或从中断恢复
- **THEN** 使用原评分路径重新执行预测，继续执行快照校验和原有资源限制

### Requirement: 维护问答与答题输入隔离

A、B、C 的答题进程 MUST NOT 获得维护工作区、维护问答索引、题集原件或标准答案。维护比例和授权范围不改变答题工具、题单、提示、策略版本、评分或已有执行。

#### Scenario: 维护后答同一题

- **WHEN** 在已有维护资料的环境分别使用 A、B、C
- **THEN** A 和 C 保持原题干。B 独立取得原生业务文档与本题非空 BIRD 提示。C 仅可查询本题准备的已发布知识
- **AND** C 提供资料前排除变更、待审内容和领域卡依据。对明确的维护问答定位、题干、已累计开放的逐题提示或参考 SQL 抄录拒绝预检和答题。未开放维护问答时仍检查题干和参考 SQL，不在诊断中转述私有文本。保留可复用的业务口径

#### Scenario: 区分普通业务说明和提示标记

- **WHEN** C 检查已发布知识中的英文单词 evidence
- **THEN** 仅当该词后接可选空白和英文或中文冒号时，按显式提示标记拒绝材料，忽略大小写
- **AND** 普通用词本身不触发拒绝。其他来源标记和原文比对仍独立生效

### Requirement: 受管题集核验与执行资料分离

受管评测 SHALL 为新冻结批次保存完整题集摘要。执行、预检、作业及跨批目标 MUST NOT 保存维护划分或其摘要。保持题单、抽样、候选库、SQL 快照、答题输入、策略、评分、预测及回放边界。

#### Scenario: 为两个数据集追加执行和恢复

- **WHEN** 对 BIRD Dev 或 KaggleDBQA 的固定或抽样批次追加策略或恢复
- **THEN** 保持原题号、题序与原始划分。B 使用当前原生说明，C 使用当前已发布知识。仅补评分不依赖资料、当前授权、维护题集或在线模型，不改写原预测和判分

#### Scenario: 拒绝错配题集

- **WHEN** 批次与受管题集的身份或完整摘要不符，即使选中题号、题干、目标库或规模相同，或者缺少可信题集依据
- **THEN** 阻止 B 和 C 新答题并说明原因，原有可核实的预测、判分与报告不受影响

### Requirement: 临时只读答题资料

宿主 SHALL 仅按当前策略提供核验后的只读临时文件，校验内容摘要与隔离回执。MUST NOT 挂载维护工作区、原始知识目录、题集、参考答案或判分。逐题摘要只用于核查，不作为执行或恢复的依据。

#### Scenario: 单次运行结束或中断

- **WHEN** B 或 C 答题结束、暂停或失败
- **THEN** 正常退出路径清理临时文件。后续运行无需恢复文件，不读取上次遗留内容。容器只能读取本题允许的资料，校验失败不得答题

### Requirement: 业务答案复核

系统 SHALL 保留 EX0 原始判定和 EX1 扩展判定的二元口径。复核 Agent 看原题、已有提示、双方选库与 SQL、EX0 和 EX1，通过原快照数据核对题意、指标粒度、SQL 和结果。仅在缺少其他依据时默认参考正确。

#### Scenario: 分别核对题意和两侧 SQL

- **WHEN** 参考或提交使用了题干未明确限定的业务条件，或者双方得到相同结果
- **THEN** 分清题目要求、数据事实和口径假设，逐侧核实指标是否回答原问题。不得从参考 SQL 倒推必选条件，不得由参考错误推断提交正确，也不得以结果相同替代语义判断。两种不同解释均有依据且分别成立时允许同时正确。

#### Scenario: 发布四种结论

- **WHEN** 查证完成
- **THEN** 仅发布正确、错误、参考错误提交正确、问题模糊同时正确和中文理由。仅错误计零。明确包含所求第一名的正确排行可判正确，参考和提交都错误计错误。替代解释须有证据

#### Scenario: 同一提交的复核

- **WHEN** 选库正确且有可执行 SQL
- **THEN** 每题独立使用该库，核对完整结果并标明预览截断。推翻参考或接受两种不同口径须另有查证支持。不能用无序包含、漏掉所求对象或碰巧相同的值掩盖关键逻辑错误

#### Scenario: 无可用的本题 SQL

- **WHEN** 已判错库、主动弃答或没有有效提交
- **THEN** 保留错误计分，无需向模型发送无效 SQL

### Requirement: 统一 Agent 复核的执行限制

所有数据集的单题 Agent 复核 SHALL 共用 600 秒整体时限。模型首轮和后续准备、双方 SQL 预览和追加查证均服从整题取消，不单独计时。追加查询不限次数。完整结果比较统一使用 90 秒、250 万行和 96 MiB 的额度。

#### Scenario: 复杂题继续查证

- **WHEN** 整题尚未到期，裁判已执行八条查询并在同轮或后续轮次继续查证
- **THEN** 仍提供只读查询和提交工具，返回真实查证结果，不提示剩余次数，按原有证据要求受理结论

#### Scenario: 分段耗时和整题取消

- **WHEN** 模型准备超过 30 秒，或单条预览或查证超过 10 秒
- **THEN** 在整题时限内继续等待，取消时终止在途操作，不发布未完成的结论

#### Scenario: 不同数据集复核相同规模的结果

- **WHEN** BIRD Dev 或 KaggleDBQA 的完整比较超过 100 万行且在统一额度内
- **THEN** 按完整结果比较，保留预览截断和原始 EX 判定，不按题目来源切换复核额度

### Requirement: BIRD Markdown 保留说明字段名

维护工作区与 B 组答题的 BIRD 表文档 SHALL 以物理列名为二级标题，依次用 `column_name`、`column_description`、`data_format`、`value_description` 标注非空内容。两者均保留绑定后的 CSV 原文、原文换行、来源路径及记录号。空白字段不得输出标签。

#### Scenario: 列别名与描述分别缺失

- **WHEN** 两列分别只提供别名和描述，另有多行取值说明或空白内容
- **THEN** 两列正文分别以 `column_name: ` 和 `column_description: ` 区分，非空取值说明只标注一次，空白内容不占位

#### Scenario: 共用生成器处理 KaggleDBQA

- **WHEN** 从 KaggleDBQA 的 JSON 生成资料
- **THEN** 维持原有库概览、列描述、核实的值域和来源，不增加 BIRD 字段标签

#### Scenario: 同源且无答案的表文档逐字一致

- **WHEN** 维护和策略 B 为相同物理表读取同一份 BIRD CSV，说明包含问号、SQL 示例、Commonsense evidence、与提示重合的公式或无标题尾列，但不含答案
- **THEN** 双方生成相同的表文档，保留有效记录的非空说明及无标题尾列中的取值说明。B 仍在独立目录生成资料，不挂载维护工作区
