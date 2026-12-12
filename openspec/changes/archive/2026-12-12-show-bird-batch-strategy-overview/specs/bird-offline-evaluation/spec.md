## MODIFIED Requirements

### Requirement: Single-question restricted DSH run

工作台 SHALL 为批次执行中的每个 `question_id` 运行新的 DSH headless 会话，通过 DSH 宿主模型运行时调用模型。会话 MUST 只收到本策略固定版本的答题指令和单条原始题干。题号、目标库、参考 SQL、evidence、难度及其他题目 MUST 留在答题进程之外。完整 BIRD Dev 运行 SHALL 提供全部 11 个候选数据库快照。A 的模型请求 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。B SHALL 在这四个工具基础上仅增加按候选库和表列读取冻结原生说明的受限工具 `read_database_description`。提示词 MUST 说明如何发现库、查看结构、执行最终查询并提交，要求最终 SQL 只输出题目所问字段和指标。执行 SHALL 使用对应策略的现行指令契约。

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

### Requirement: Verify managed answers before publication

受限 DSH 的新协议 SHALL 让 Agent 使用 `submit_answer` 引用成功的 `query_sqlite` 调用，或以 `abstain: true` 弃答。成功试查 SHALL 返回由运行器生成的会话内查询引用。提交工具 MUST 拒绝未知、失败或其他会话的引用，同题只接受首次有效提交，并 SHALL 结束答题。调度器 MUST 从匹配的成功调用取得原样 SQL 和发现 ID。预测发布前 MUST 在所选只读候选库的快照上，按完整评分的执行预算实际执行该 SQL 并完成验证。验证 MUST 独立于参考 SQL 和目标库。验证失败的 SQL MUST NOT 进入预测。原始答题文本和诊断 SHALL 留在私有运行记录。操作者提供的离线预测和独立重评 SHALL 使用版本化评分规则，并记录原版 BIRD EX。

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

### Requirement: Versioned column projection equivalence

新评测与离线重评 SHALL 使用列映射判定。选库正确且两条 SQL 均成功执行时，按 SQLite 返回的列数判断。提交列少于参考列时判定不一致。列数相等时允许整张提交结果统一重排列。提交列更多时允许选取与参考列数相等的一组提交列后重排。每个候选使用固定的一一列映射，按完整行集合比较，沿用原版行顺序、重复次数、列别名和精确值的口径。存在等价候选时判为正确，排除全部候选后才判为不一致。达到资源或时间上限且无法完成比较时 SHALL 给出诊断。

#### Scenario: Compare with a fixed mapping for all rows

- **WHEN** 两边列数相等且统一交换提交列可以使完整行集合相等，或列数更多且存在等价列子集
- **THEN** 列映射重评判为正确
- **WHEN** 提交缺列，或所有固定的列映射仍有行值或字段配对差异
- **THEN** 列映射重评判为不一致

#### Scenario: Preserve the BIRD baseline

- **WHEN** 同一预测在原版 BIRD EX 与列映射重评使用不同的比较规则
- **THEN** 两种判分分别记录，新判定包含专用评分版本。独立重评须保留原判分和原预测

## REMOVED Requirements

### Requirement: Fixed BIRD batch plan

**Reason**: 仅支持冻结题单和独立策略执行，取消旧结果兼容路径。

**Migration**: 使用「Freeze BIRD batch inputs in the shared snapshot store」的现行入口。旧运行目录不自动迁移或改写。

### Requirement: Bind independent answer executions to a frozen batch

**Reason**: 仅支持冻结题单和独立策略执行，取消旧结果兼容路径。

**Migration**: 使用「Bind one answer execution per strategy to a frozen batch」的现行入口。旧运行目录不自动迁移或改写。

## ADDED Requirements

### Requirement: Freeze BIRD batch inputs in the shared snapshot store

工作台 SHALL 按非空、唯一且有序的有效题号清单创建固定批次。批次 SHALL 保存所选题的操作者元数据、登记模型配对以及完整 11 库快照的可校验绑定。工作台新计划 MUST 可在没有执行、策略指令、答题镜像及逐题尝试时发布。执行计划 SHALL 绑定解析后的模型调用控制、指令原文与版本、答题镜像标识及评分版本。批次计划 SHALL 含候选库的数据库映射和文件指纹，并引用宿主发布的不可变共享版本。答题、SQL 验证、评分、续跑和离线重评 MUST 使用批次绑定的同一快照版本。续跑 SHALL 核对当前运行契约，逐题记录实际评分版本。每次答题 MUST 复用既有受限单题契约，启动独立 DSH 会话。批次凭据和报告文件 MUST 留在答题环境之外。

#### Scenario: Plan a fixed selection across databases

- **WHEN** 操作者以两个不同目标库的有效题号创建批次
- **THEN** 计划保留提交顺序和每一道题的目标库，两题共用一份可校验的 11 库快照，纯计划不得单独答题

#### Scenario: Reject an invalid or changed batch input

- **WHEN** 题号清单为空、重复或超出题集，或者续跑发现快照签名或运行契约不一致
- **THEN** 操作失败且不请求模型

#### Scenario: Require a frozen parent and shared snapshot

- **WHEN** 读取无冻结父批次的独立原执行、自带快照的批次或来源不完整的记录
- **THEN** 拒绝将其用作当前批次或策略执行，不生成替代来源或改写文件

#### Scenario: Reject a missing or modified shared snapshot

- **WHEN** 绑定的共享版本缺失、被篡改，或者其引用越出受信存储边界
- **THEN** 运行和重评拒绝使用该引用，保留先前已发布的批次结果

### Requirement: Bind one answer execution per strategy to a frozen batch

评测器 SHALL 在同一批次上使用相同的有序题号、冻结题干、私有评分输入及可校验的全体候选库快照创建独立执行。每次执行 MUST 绑定所属批次、执行标识、策略、可用资料版本、模型与调用控制、提示词及镜像身份、评分版本。每题尝试、预测、判分、重评与回放 MUST 可定位到所属执行。A 使用已有四个答题工具，资料版本为空。

#### Scenario: Create independent executions in either order

- **WHEN** 冻结批次上任一策略已有预测和正式评分，所有者选择另一策略
- **THEN** 两次题号、顺序、题干、候选映射和快照一致，新执行从未答开始并生成独立尝试
- **AND** 已有执行的产物和重评来源可核查，同批不能重复创建已发布的策略执行

#### Scenario: Resume the selected execution at its own publication boundary

- **WHEN** 所选策略的首题预测已发布、正式评分未发布时进程中断，随后显式继续
- **THEN** 只补该执行的判分，跳过该执行已完成题，其他执行的尝试和得分不参与恢复
- **AND** 绑定快照或运行契约不可验证时显示具体诊断，暂停新的模型调用
