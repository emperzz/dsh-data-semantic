## MODIFIED Requirements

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
