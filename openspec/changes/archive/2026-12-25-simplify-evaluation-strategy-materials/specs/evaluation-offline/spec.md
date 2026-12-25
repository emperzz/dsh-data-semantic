## MODIFIED Requirements

### Requirement: Single-question restricted DSH run

工作台 SHALL 为批次执行中的每个 `question_id` 运行新的 DSH headless 会话，通过 DSH 宿主模型运行时调用模型。会话 MUST 只收到本策略固定版本的答题指令和单条用户消息。A、C 仅获原始题干。仅在 BIRD Dev 中，B 可在题干后附上冻结的本题非空 evidence。题号、目标库标识、参考 SQL、难度、其他题目以及 A、C 的 evidence 字段 MUST 留在答题进程之外。完整 BIRD Dev 运行 SHALL 提供全部 11 个候选数据库快照。A 的模型请求 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。三种策略的 get_sqlite_schema SHALL 支持正式工具的可选 table 参数，只返回 SQLite 结构。B SHALL 仅增加普通 read，凭固定索引读取绑定的候选库文档，文件读取范围限于该只读目录。提示词 MUST 说明如何发现库、查看结构、执行最终查询并提交，要求最终 SQL 只输出题目所问字段和指标。执行 SHALL 使用对应策略的现行指令契约。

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
- **AND** B 仅可查阅本次运行准备的只读说明资料，C 仅可查阅本题准备的已发布知识，答题进程仅能借助宿主转发的 DSH 原生消息流调用所选模型

#### Scenario: Read optional descriptions without disclosing the target database

- **WHEN** B 依据自主发现的候选库/表/列读取文档，或跳过文档直接查询
- **THEN** 所有候选库遵循相同读取规则，普通 read 可以分段读取，文档给出来源，宿主记录本题所用资料摘要
- **AND** 空结果、空说明、非法标识和读取故障可区分。文档调用不能作为 `query_ref` 提交，SQL 验证、提交和评分规则不变

### Requirement: Bind one answer execution per strategy to a frozen batch

评测器 SHALL 在同一批次上使用相同的有序题号、冻结题干、私有评分输入及可校验的全体候选库快照创建独立执行。每次执行 MUST 绑定所属批次、执行标识、策略、模型与调用控制、提示词及镜像身份、评分版本。每题尝试、预测、判分、重评与回放 MUST 可定位到所属执行。A 使用已有四个答题工具。执行 MUST NOT 绑定或恢复历史说明和知识版本。

#### Scenario: Create independent executions in either order

- **WHEN** 冻结批次上任一策略已有预测和正式评分，所有者选择另一策略
- **THEN** 两次题号、顺序、题干、候选映射和快照一致，新执行从未答开始并生成独立尝试
- **AND** 已有执行的产物和重评来源可核查，同批不能重复创建已发布的策略执行

#### Scenario: Resume the selected execution at its own publication boundary

- **WHEN** 所选策略的首题预测已发布、正式评分未发布时进程中断，随后显式继续
- **THEN** 只补该执行的判分，跳过该执行已完成题，其他执行的尝试和得分不参与恢复
- **AND** 绑定快照或运行契约不可验证时显示具体诊断，暂停新的模型调用

### Requirement: Resolve an explicit built-in execution contract

准备执行 MUST 以显式选定的内置策略解析指令版本、允许工具和资料要求，并将实际策略绑定到冻结题单和独立执行。不能仅凭资料是否存在推断策略。读取和续跑 SHALL 核对运行契约，仅新答题依赖对应资料，只支持 A 基础工具、B 额外文本资料和 C 本地 Semantic 知识。

#### Scenario: Reject an incompatible binding

- **WHEN** 准备执行时策略未知、新答题缺少必需资料、临时文件校验失败，或续跑时指令与选定策略不符
- **THEN** 拒绝发布或请求答题，不回退其他策略。已保存预测仍按原有补评和独立重评规则处理

#### Scenario: Share inputs without sharing attempts

- **WHEN** 受限契约用于同一现行冻结题单上的不同内置策略
- **THEN** 各策略复用原顺序、题干、私有判分输入与共享快照，独立保存尝试、预测及评分。模型只接收该契约允许的指令、工具上下文和本题用户消息

#### Scenario: Reject retired strategy plans

- **WHEN** 直接读取旧格式的冻结题单或执行，包括同名但输入不同的 B 或 C
- **THEN** 不接入现行成绩、不续跑或重评，不改写旧文件

### Requirement: Bind question evidence to B alone

B SHALL 按需查阅原生说明，仅 BIRD Dev 随题提供本题非空 evidence。每次答题 MUST 只从本批已核验的冻结题目生成用户消息，逐次核对消息和工具，保留可核查的输入类型。评分、重评、SQL 验证和基础题干不变。

#### Scenario: Supply just the selected hint

- **WHEN** B 运行或续答有非空提示的题
- **THEN** 单条用户消息按 Question、Evidence 两段提供原题与提示原文，不能混入同批其他提示、评分记录或运行诊断
- **AND** 更换提示、使用仅支持说明的旧版指令或改变工具集合的请求被拒绝。含提示的请求不标为纯题干

#### Scenario: Keep blank evidence identical to the original question

- **WHEN** 本题 evidence 为空或全空白
- **THEN** B 只收到原题，保留 B 的绑定、作答与独立判分，不添加空标题或默认提示

### Requirement: KaggleDBQA 原生说明与知识边界

系统 SHALL 复用 A 基础 SQLite 工具，B 仅增加普通 read 以读取本次运行准备的文档，C 仅增加查询本实例当前已发布知识的工具。不得构造逐题 evidence。

#### Scenario: 按物理快照筛选说明

- **WHEN** B 预检或准备读取 KaggleDBQA_tables.json 的资料
- **THEN** 仅保留可用库概览、按原表原列及表索引对齐的列说明和可核实值域，排除通配符、人工替代名、歧义及错误复用的映射
- **AND** 可用说明修订后可继续，候选库不符或无有效说明阻止 B 新答题

#### Scenario: C 独立使用知识

- **WHEN** 新增 C 执行
- **THEN** 仅从当前实例发布目录准备本题资料，空知识时拒绝 C 新答题，A 和 B 可独立运行

### Requirement: 维护问答与答题输入隔离

A、B、C 的答题进程 MUST NOT 获得维护工作区、维护问答索引、题集原件或标准答案。维护比例和授权范围不改变答题工具、题单、提示、策略版本、评分或已有执行。

#### Scenario: 维护后答同一题

- **WHEN** 在已有维护资料的环境分别使用 A、B、C
- **THEN** A 和 C 保持原题干。B 仍只按原规则取得筛选后的业务文档与本题非空 BIRD 提示。C 仅可查询本题准备的已发布知识
- **AND** C 提供资料前排除变更、待审内容和领域卡依据。对明确的维护问答定位、题干、已累计开放的逐题提示或参考 SQL 抄录拒绝预检和答题。未开放维护问答时仍检查题干和参考 SQL，不在诊断中转述私有文本。保留可复用的业务口径

### Requirement: 受管题集核验与执行资料分离

受管评测 SHALL 为新冻结批次保存完整题集摘要。执行、预检、作业及整轮目标 MUST NOT 保存维护划分或其摘要。保持题单、抽样、候选库、SQL 快照、答题输入、策略、评分、预测及回放边界。

#### Scenario: 为两个数据集追加执行和恢复

- **WHEN** 对 BIRD Dev 或 KaggleDBQA 的固定或抽样批次追加策略、恢复或独立重评
- **THEN** 保持原题号、题序与原始划分。B 使用当前原生说明，C 使用当前已发布知识。仅补评分和独立重评不依赖资料、当前授权、维护题集或在线模型，不改写原预测和判分

#### Scenario: 拒绝错配题集

- **WHEN** 批次与受管题集的身份或完整摘要不符，即使选中题号、题干、目标库或规模相同，或者缺少可信题集依据
- **THEN** 阻止 B 和 C 新答题并说明原因，原有可核实的预测、判分与报告不受影响

## ADDED Requirements

### Requirement: Prepare current BIRD native descriptions for B

宿主 SHALL 从已登记候选库的 database_description 表级 CSV 准备只读业务文档，校验数据库映射，按库、表与物理列关联原文并保留来源。宿主 MUST 对照冻结的候选库快照，并以与批次完整题集摘要相符的输入筛除题干、提示和答案等私有文本。

#### Scenario: Prepare valid and partially covered candidate databases

- **WHEN** CSV 含 BOM、历史编码、引号或多行字段、空说明、空尾列以及缺表列或映射歧义
- **THEN** 可核实的记录绑定到对应物理列并保留原文，覆盖分母取全部候选库、表和物理列。仅有原列名、重复和歧义的记录不计入有效覆盖，异常可查，无可用说明不得启动 B

#### Scenario: Refresh documents on a new run

- **WHEN** 预检、确认、排队或暂停后受管说明发生有效修订
- **THEN** 在实际答题时按当前资料准备，同一次运行可复用，显式继续时重新准备
- **AND** 当前无有效说明或候选库不匹配时阻止 B 新答题并提示原因，不回退到 A

### Requirement: Query current published Semantic knowledge for each C question

C 在基础工具上只能增加 `search_knowledge`、`get_knowledge`、`resolve_knowledge_fields` 和 `match_metric`。C SHALL 沿用基础指令，按正式业务问答原则优先核实和使用适用的已发布定义，并以与 A 相同的选库、试查、提交和评分规则答题。每次模型请求 MUST 核对指令、工具和原题。C 不接收题目提示、原生说明、变更或写入工具。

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
- **THEN** C 的专用说明与实际参数支持解析字段、按资产展开 bindings、按资产或指标展开 dependencies。指引模型核对并复用相关定义，区分明细和汇总，只对无法确定的部分从数据推断
- **AND** 一次未命中、工具失败或冲突不能证明定义不存在。关键歧义无法解决时按已有协议弃答，不强制某一调用序列

#### Scenario: 使用与展开能力匹配的 C 版本

- **WHEN** 新建 C 执行或尝试用旧 C 提示续答
- **THEN** 新执行绑定更新后的独立提示和可实际展开的镜像，旧提示不能混用续答。A/B 工具、提示、资料和评分保持不变

### Requirement: 临时只读答题资料

宿主 SHALL 仅按当前策略提供筛选后的只读临时文件，校验内容摘要与隔离回执。MUST NOT 挂载维护工作区、原始知识目录、题集、参考答案或判分。逐题摘要只用于核查，不作为执行或恢复的依据。

#### Scenario: 单次运行结束或中断

- **WHEN** B 或 C 答题结束、暂停或失败
- **THEN** 正常退出路径清理临时文件。后续运行无需恢复文件，不读取上次遗留内容。容器只能读取本题允许的资料，校验失败不得答题

## REMOVED Requirements

### Requirement: Publish reproducible BIRD native description versions

**Reason**: 资料按实际答题准备，取消历史绑定。
**Migration**: 见本次新增的 Prepare current BIRD native descriptions for B。

### Requirement: Use a frozen published Semantic catalog for C

**Reason**: 资料按实际答题准备，取消历史绑定。
**Migration**: 见本次新增的 Query current published Semantic knowledge for each C question。
