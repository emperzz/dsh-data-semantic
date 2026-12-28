## ADDED Requirements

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

## REMOVED Requirements

### Requirement: Offline batch regrade

**Reason**: 移除批次与独立运行离线重评。
**Migration**: 保留首次评分、补评分和逐题查询。

## MODIFIED Requirements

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

### Requirement: Run recording and regrading

每次运行 SHALL 先保存原始预测和包含版本、评分元数据、数据库根目录及发现映射的私有清单，再开始逐题评分。结果 SHALL 包含题目标识、目标和选择的数据库信息、状态、EX 和评分版本，且能按 `question_id` 从命令行查询。独立 CLI MUST 保留首次评分和查询，拒绝旧 regrade 命令。

#### Scenario: 查阅已发布结果

- **WHEN** 原输入已移除，操作者按题号查询已保存的评分
- **THEN** 返回该题记录，查询不重新执行 SQL 或调用模型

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

### Requirement: Freeze batch inputs in the shared snapshot store

工作台 SHALL 按非空、唯一且有序的有效题号清单创建固定批次。批次 SHALL 保存所选题的操作者元数据、登记模型配对以及该数据集完整候选库快照的可校验绑定。工作台新计划 MUST 可在没有执行、策略指令、答题镜像及逐题尝试时发布。执行计划 SHALL 绑定解析后的模型调用控制、指令原文与版本、答题镜像标识及评分版本。批次计划 SHALL 含候选库的数据库映射和文件指纹，并引用宿主发布的不可变共享版本。答题、SQL 验证、评分、续跑和 Agent 复核 MUST 使用批次绑定的同一快照版本。续跑 SHALL 核对当前运行契约，逐题记录实际评分版本。每次答题 MUST 复用既有受限单题契约，启动独立 DSH 会话。批次凭据和报告文件 MUST 留在答题环境之外。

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

评测器 SHALL 在同一批次上使用相同的有序题号、冻结题干、私有评分输入及可校验的全体候选库快照创建独立执行。每次执行 MUST 绑定所属批次、执行标识、策略、模型与调用控制、提示词及镜像身份、评分版本。每题尝试、预测、判分、复核与回放 MUST 可定位到所属执行。A 使用已有四个答题工具。执行 MUST NOT 绑定或恢复历史说明和知识版本。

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

### Requirement: Bind question evidence to B alone

B SHALL 按需查阅原生说明，仅 BIRD Dev 随题提供本题非空 evidence。每次答题 MUST 只从本批已核验的冻结题目生成用户消息，逐次核对消息和工具，保留可核查的输入类型。评分、复核、SQL 验证和基础题干不变。

#### Scenario: Supply just the selected hint

- **WHEN** B 运行或续答有非空提示的题
- **THEN** 单条用户消息按 Question、Evidence 两段提供原题与提示原文，不能混入同批其他提示、评分记录或运行诊断
- **AND** 更换提示、使用仅支持说明的旧版指令或改变工具集合的请求被拒绝。含提示的请求不标为纯题干

#### Scenario: Keep blank evidence identical to the original question

- **WHEN** 本题 evidence 为空或全空白
- **THEN** B 只收到原题，保留 B 的绑定、作答与独立判分，不添加空标题或默认提示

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

### Requirement: 同题小结果复用

预测发布前 SHALL 在所选快照上按原预算独立完成验证。宿主 MAY 把完整验证所得的小结果用于该题同一次连续执行的正式评分。复用 MUST 绑定数据库、快照、原样 SQL 和评分预算，保持EX0、列投影、参考 SQL 检查和超时预算。复用数据仅驻留内存。

#### Scenario: 验证后发布并评分

- **WHEN** 已发布的预测来自同一题刚完成的验证且结果满足复用条件
- **THEN** 评分可复用验证得到的行集合和列数，只执行参考查询，并照常发布判分

#### Scenario: 完整执行或重新评分

- **WHEN** 结果超出复用上限、不能确认函数稳定、绑定不匹配，或从中断恢复
- **THEN** 使用原评分路径重新执行预测，继续执行快照校验和原有资源限制

### Requirement: 受管题集核验与执行资料分离

受管评测 SHALL 为新冻结批次保存完整题集摘要。执行、预检、作业及跨批目标 MUST NOT 保存维护划分或其摘要。保持题单、抽样、候选库、SQL 快照、答题输入、策略、评分、预测及回放边界。

#### Scenario: 为两个数据集追加执行和恢复

- **WHEN** 对 BIRD Dev 或 KaggleDBQA 的固定或抽样批次追加策略或恢复
- **THEN** 保持原题号、题序与原始划分。B 使用当前原生说明，C 使用当前已发布知识。仅补评分不依赖资料、当前授权、维护题集或在线模型，不改写原预测和判分

#### Scenario: 拒绝错配题集

- **WHEN** 批次与受管题集的身份或完整摘要不符，即使选中题号、题干、目标库或规模相同，或者缺少可信题集依据
- **THEN** 阻止 B 和 C 新答题并说明原因，原有可核实的预测、判分与报告不受影响
