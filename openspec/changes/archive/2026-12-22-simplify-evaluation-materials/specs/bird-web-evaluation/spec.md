## MODIFIED Requirements

### Requirement: Compare two executions question by question

工作台 SHALL 在同一批次对照所选两种策略的执行，显示全题覆盖、可用判分的分子分母、评分口径、运行条件和按题配对结果。报告 SHALL 区分双方皆对、仅基准侧对、仅观察侧对、双方皆错，以及不可配对的原因。逐题支持核对两侧选库、SQL、诊断、耗时和 token，可用统计须说明样本数。

#### Scenario: Compare mixed outcomes

- **WHEN** 两侧结果覆盖四种同口径配对，另有基础设施故障、未完成或评分版本不一致的题
- **THEN** 每道计划题恰有一行，四格仅计双方均有同口径判分者，其余显示两侧状态和原因。可从行进入相应尝试
- **AND** 缺失用量显示未知，零分母显示不可用，不触发模型或重评

#### Scenario: Identify changes in the comparison conditions

- **WHEN** 两种策略的模型、调用限制、镜像、指令或逐题评分版本存在差异或未知
- **THEN** 报告展示差异。当前 EX 只配对双方可核验的相同评分版本。原版 BIRD EX 必须来自双方可核验的现行评分记录，未知版本、缺失原版值或损坏记录不得直接配对，也不得从当前 EX 推断原版 EX

#### Scenario: Explain each judgment using the selected pairing basis

- **WHEN** A 的当前 EX 为 1、原版 BIRD EX 为 0，B 的两种 EX 均为 1
- **THEN** 选原版后该题为仅 B 对，配对表及两侧展开详情均以原版 EX 标明 A 错、B 对。另列当前正式原因时明确标注所属口径
- **AND** 切回当前 EX 后该题为双方都对。缺失所选判定时显示不可用，不用其他口径填补

#### Scenario: Count a verified original comparison even when current grading failed later

- **WHEN** 现行评分器已对两侧产生原版 BIRD EX，A 为 0 且随后列映射失败使当前 EX 为空，B 两种 EX 均为 1
- **THEN** 原版口径的两侧各有一道有效题，配对为仅 B 对。当前口径缺少有效判分，不计入可比题，正式覆盖不变

### Requirement: Explain document access and cost in a paired comparison

工作台 SHALL 对照全题覆盖、准确率和可比题表现，并对双方均答对的题提供同题成本比较。报告不采集或展示工具调用次数、调用题数、命中或送达统计。

#### Scenario: Compare cost at equal answer quality

- **WHEN** 两组的同口径结果包含双方均正确题与单侧正确题，部分 token 或耗时缺失
- **THEN** 总览保留全部分配题的两侧表现、退化与改善；双方均正确子集按指标仅用双侧均有记录的同一批题比较，并标注各指标的有效题数

### Requirement: Open a BIRD batch at its strategy overview

「查看结果」选中批次 SHALL 默认显示批次、所属轮次（如有）、题数、数据集、模型、评分口径和策略来源。A 基础工具、B 额外文本资料和 C 本地 Semantic 知识 SHALL 并列展示状态、已判分与计划题数、选库准确率、选对库后的 SQL 准确率、端到端 EX、可获得的用量。每项准确率 SHALL 可查分子分母，成本包含重试并逐项列有效题数。不得把缺失数据、无有效判分或未知来源解释为错误答案、零成本或零准确率。

#### Scenario: Open an empty or partially executed batch

- **WHEN** 只冻结题单、只运行 B、只运行 A，或执行处于准备、暂停、中断或故障状态
- **THEN** 各策略的状态清晰可辨，未运行的策略无冒用成绩，可查看已有结果与缺失说明，仍可按原规则单独准备尚未创建的策略
- **AND** 无执行不读取虚构的执行报告，不产生模型调用或判分
- **AND** 真实报告中分母为零的准确率展示实际分子、分母和无有效题提示，不显示零准确率。没有执行时保持无成绩

#### Scenario: Read a paired result without selecting an execution

- **WHEN** 同一批次的 A、B 各有一份可核实的执行，无论谁先运行或各自判分多少
- **THEN** 默认按 B 相对 A 展示双方各自有效题与同口径可比题的分子分母、仅 B 对、仅 A 对、双方对、双方错、不可比及其原因，净变化以可比题为分母，零可比时无变化率
- **AND** 可核对条件差异和双方均正确的同题成本，切换当前 EX 与原版 BIRD EX 时按对应口径重算同题统计

#### Scenario: Isolate unreadable executions

- **WHEN** 一侧的执行计划或逐题记录无法读取，包括已完成执行缺失正式 EX
- **THEN** 单侧读取故障有提示且不遮蔽另一侧，已占用但关联失效的策略不显示为未创建，刷新可恢复，不同冻结来源不可配对，运行或暂停中的部分成绩仍可查看

#### Scenario: Verify the frozen parent on every report read

- **WHEN** 固定或抽样批次已发布执行和成绩，磁盘上的冻结题单丢失、被替换、变为链接或不再匹配控制库冻结摘要
- **THEN** 批次总览、单执行报告、题目详情和重评均拒绝返回成绩，说明冻结题单无法核验。整轮总览排除该批，成绩和对照不计入该批的任何一侧。直接按作业查询的重评及其成绩摘要也不得绕过检查。不得受理新的重评
- **AND** 结果目录按受影响的来源标记不可用，缓存完成时间不能跳过核验。无关批次和其他轮次可读。恢复原题单后，同一读取器刷新即恢复，不需要原始数据集、在线模型、重新评分或重启

### Requirement: Show BIRD strategy results across round batches

「查看结果」与「离线重评」SHALL 共用批次范围选择，默认整轮。「查看结果」SHALL 按轮选择，显示题集、模型、轮次标识、评分口径、范围、分配和可核验冻结题数，直接并列显示 A 基础工具、B 额外文本资料和 C 本地 Semantic 知识的状态、正式覆盖、三项准确率、用量。每个策略的完整成绩 MUST 由同一轮预定题集每题恰一个该策略的正式 EX 组成。未运行、未分配、待答题、待评分、基础设施故障、不可读取和无有效分母必须可辨。不得合并不同策略填空。

正式成绩 SHALL 以当前 EX 和批次报告规则逐题累计分子分母，零分母明示不可用。用量逐项列含重试的可用题数与合计，缺失不计零。整轮独立重评 SHALL 按单一策略取每批相应执行最近成功发布的重评，每题至多一次，进度以整轮题数为分母，准确率按实际重评结果计算。读报告 MUST 沿用所有者保护，不启动模型、不判分或改写成绩。

#### Scenario: Publish the same scores as one batch and as multiple batches

- **WHEN** 两轮以相同的正式逐题判分覆盖相同题集，其中一轮拆成不同大小的多个批次
- **THEN** 两轮三项准确率的分子和分母分别相同，尾批与其他批次中的每题权重相同

#### Scenario: Switch between round and batch reports

- **WHEN** 操作者在查看结果或离线重评中从整轮切换到一批，再返回
- **THEN** 查看结果可从整轮并列成绩进入批次总览或相应策略、同题差异，离线重评显示明确执行的报告、记录及发起入口，返回时恢复适用的轮次和来源
- **AND** 逐题详情及回放定位至实际批次、执行及题目
- **AND** 在离线重评明确选择 B 后，仅切回整轮总览再进重评仍显示同轮 B。明确进入 A 的逐题结果再切至重评使用 A，不自动提交

#### Scenario: Keep sources separate when strategies cover different batches

- **WHEN** 两批分别只测 A 和 B，且均已重评
- **THEN** 各策略只有自身一批的成绩，均无完整覆盖，可比为零，重评不混用
- **AND** 在另一批补齐 B 后只有 B 可能完整，A 的成绩保持原样

#### Scenario: Keep the completed result while the next round is still running

- **WHEN** 上一轮至少一种策略完整可读，下一轮仍在进行
- **THEN** 默认仍显示最近完成且可读的那轮，各策略分别标识完整性，显式选择进行中的轮次后刷新保持该轮
- **AND** 无完整可读结果时可查看首轮或最近进行中的轮次，已有 B 时无需先创建 A

#### Scenario: Browse a round before its first execution

- **WHEN** 首轮已有冻结题单，尚无任何策略执行
- **THEN** 目录与总览显示轮次标识、已分配数、总题数和已冻结的有序题号，明示未运行、无成绩
- **AND** 不产生任何策略执行、预测、判分、重评或答题调用。若另有完整可读成绩，仍优先显示最近完成的一轮

#### Scenario: Check availability on each catalog refresh

- **WHEN** 上次已查过完成时间，刷新时最新完整轮次的执行计划暂时不可读
- **THEN** 目录标识受影响来源，默认选择仍有完整可读成绩的最近轮次。显式选中时提示故障，恢复后可读
- **AND** 缓存完成时间不能绕过计划核验，轮询无需重新扫描所有历史逐题文件
- **AND** 全量固定批次已确认归属而执行计划无法读取时，首次查目录与缓存预热后均标明该来源不可用

#### Scenario: Require an explicit strategy for regrades of an executed round

- **WHEN** 查询已有执行的轮次或全量固定批次的离线重评
- **THEN** 重评查询必须带实际策略，缺少策略时拒绝请求。零执行轮次的重评查询只提供分配。正式成绩从整轮总览按策略汇总，总览按轮次或固定父批次读取，不能指定任意执行组合

#### Scenario: Browse independently recorded and unavailable results

- **WHEN** 有可核实全题集覆盖的独立固定批次和部分覆盖的固定批次
- **THEN** 全量固定批次以自身为独立范围，本批各策略同属一项，不与抽样轮或其他固定批次合并。部分批次只在批次入口浏览，故障有明确反馈

#### Scenario: Detect an unavailable score in an earlier batch

- **WHEN** 一个早期批次的已发布评分暂时不可读
- **THEN** 单执行报告不可用。整轮总览标明故障并排除该批该侧成绩，保留其他受检结果。父题单不可核实时排除该批双方，不能继续标为完整，原位恢复后刷新可读
- **AND** 总览已发现唯一完整策略缺分时，轮次选择器不能继续以缓存完成时间标记完整。另有完整可读策略时保留其完成状态

#### Scenario: Apply one source check to all round views

- **WHEN** 某批受理记录与轮次身份、分配题号、模型、快照或冻结题单不符，或批次计划数与实际分配数不符
- **THEN** 目录标记相关来源不可用，整轮重评拒绝该来源。总览按实际分配计算范围，仅排除该批成绩，不挤占后续批次的位置
- **AND** 已占用策略的执行关联无法核实时，标为不可核实，不作为未创建策略推荐补测，不通过失效关联读取详情或控制。原位恢复后刷新可读

#### Scenario: Aggregate regrades without filling missing coverage

- **WHEN** 一轮的部分批次已有独立重评，其中一批重复重评
- **THEN** 整轮仅汇总各批对应策略最近成功的一次，展示题集覆盖和已重评明细
- **AND** 选择批次可查看该批各次重评记录，离线重评保留当前判定和原预测

### Requirement: Navigate from round results to authorized BIRD evidence

整轮总览 SHALL 显示各批次的覆盖、成绩与缺少的策略。操作者 SHALL 能按策略、差异或不可比原因进入相应批次与题目，核对两侧判定、SQL、用量、说明、尝试与 DSH 会话。仅使用当前明确目标进行控制与重试。

#### Scenario: Return to a filtered round

- **WHEN** 从指定轮次、策略或分类下钻，关闭回放、返回或刷新
- **THEN** 保留仍适用的轮次、策略、筛选和比较口径。切换范围后旧名单、进度、详情和回放不得覆盖当前选择，窄屏也可查看
- **AND** 批内修改配对口径后返回，恢复进入批次前的整轮口径、分类和仍匹配的展开题目。
- **AND** 缺少策略时可定位到该批，也可进入当前轮次的策略计划。浏览、定位和预检不触发批量执行。只有明确确认计划才授权其中列明的操作，单批控制和离线重评仍须独立确认

#### Scenario: Read round summaries once and protect evidence

- **WHEN** 打开总览、切换分类和口径或展开一题
- **THEN** 整轮文件扫描与投影在宿主主线程外进行，相同上下文的重叠读取共享工作，不为比较重复扫描同一执行。分类和口径使用已读摘要，展开只取目标题详情
- **AND** 临时服务故障标明同范围上次数据过时。来源失效移除受影响成绩。401 或 403 清除受保护的报告、详情、回放及操作，授权恢复后重新读取

### Requirement: Analyze matched BIRD results by group

整轮与批次 SHALL 在同题差异中按目标库、难度、题目有无 evidence、指定策略的当前正式失败原因分组。每个维度 MUST 覆盖所选范围一次。只在同一冻结批次按题号配对后累计，组内明示口径、方向、可比与总数、改善、退化、不可比、双方可比正确数及净变化。净变化以可比数为分母。用量 SHALL 逐项仅取同口径双方都对且两侧完整的样本，显示有效数、合计和观察侧减基准侧的差值。

#### Scenario: Compare unequal batches and coverage

- **WHEN** 一轮按 3、4、1 题分批，A 正式正确 5/8，B 为 2/4，四道可比题中当前 A 对 1 题、B 对 2 题，原版 A 对 0 题、B 对 2 题
- **THEN** 各维度组内四格、缺口和有效用量可合回总计。当前 EX 净增 25 个百分点，切换原版后净增 50 个百分点，正式成绩不变
- **AND** 单批使用同样算法，真实零值计入，少一侧记录的指标剔除该题，零样本不展示零成本或差值

#### Scenario: Retain gaps without inventing scores or metadata

- **WHEN** 某组缺一侧、零可比、来源损坏、未知版本、尚未分配或没有可读题目摘要
- **THEN** 保留可核实侧及不可比原因，零可比无净变化率。缺少分组依据的范围单列，不推断题号、目标或判定。损坏父题单排除双方，损坏执行仅排除该侧
- **AND** 已发布状态与当前 EX 矛盾的执行不能进入组内成绩、比较或详情。允许已产生原版判定后当前列映射失败的合法记录

#### Scenario: Relate changes to observed diagnostics

- **WHEN** 查看任一侧的失败原因，且存在重试、未尝试和未创建执行
- **THEN** 正式原因标明策略和当前口径。
- **AND** 已保存预测的答题尝试号断档或类型不符时，不能把剩余记录当完整成本。
- **AND** 提示分组仅描述观察结果，不把整体策略差异单独归因于提示或说明。改变配对口径不改写诊断证据

### Requirement: Keep BIRD group coverage available without readable summaries

进入整轮或冻结批次 SHALL 可直接选择分组，即使没有执行或没有可读摘要。相关预检失败信息不得误指另一策略。

#### Scenario: Enter an empty or wholly unreadable scope

- **WHEN** 首次查看零执行、部分未分配或没有可读摘要的范围
- **THEN** 保留未运行或来源故障提示和可核实的冻结题号。按实际范围列出缺口，不虚构题目、分数、判分分母、净变化或成本。选择分组不发起额外请求或操作
- **AND** 抽样批次的分配凭据失效时，零执行总览也不得提供冻结题号或策略创建入口。准备中的批次按未冻结列示

### Requirement: Explain average and incremental BIRD usage

工作台 SHALL 按策略逐项给出输入、输出 token和耗时的含重试合计、每题平均和有效样本量。每净新增一道正确题的额外 token SHALL 使用全部可比题两侧输入与输出的合计差除以净改善题数，方向与对照一致。双方均正确的成本仍逐项取双侧完整样本。

#### Scenario: Include all matched outcomes and exclude gaps

- **WHEN** 可比题含单侧正确和双方都错，另有未配对题，全部可比题两侧输入、输出完整且净改善为正
- **THEN** 仅可比题进入总 token 差，包含其重试，负值表示节约，真实零值照常计入。改变口径或选组后重新计算

#### Scenario: Withhold an undefined incremental cost

- **WHEN** 缺少任一可比题的任一侧输入或输出、无可比题、净改善为零或为负
- **THEN** 不显示额外 token 数值，说明不适用或缺失原因。某项无有效样本时不展示零均值

### Requirement: Identify BIRD sources consistently across screens

运行、历史、结果、批次及重评 SHALL 对同一对象使用一致的短标识和可核对的题数、已有时间。重评作业和策略执行来源必须可区分，选择与操作依旧按完整标识绑定。

#### Scenario: Trace a round through run history and regrades

- **WHEN** 从运行历史核对某一轮的批次及策略，再看结果与重评
- **THEN** 同一轮短号一致，时间说明实际含义，不推断轮次序号。全量固定批次用父批次标识，重评标明实际策略和可用的执行来源

#### Scenario: Return from model controls without choosing another target

- **WHEN** 操作者在整轮使用原版 EX、目标库分组和仅 B 对分类展开一题，切到运行页再直接返回
- **THEN** 无论运行页没有批次还是记着别的批次，仍回到原轮、分组、口径和分类，只在重新核实题目归属后展开。浏览不发起控制请求
- **AND** 明确选择批次或执行、创建或进入计划后以新选择为准。已撤销的来源和失效授权不能恢复旧证据或回放

### Requirement: Select a matched comparison in the workbench

单批和整轮 SHALL 默认 B 相对 A，仅可切换 C 相对 A、C 相对 B。比较反映策略整体差异，MUST NOT 分别归因于说明或提示。所选方向 MUST 统一约束统计、成本、分组、缺口、分类、详情与回放。宿主 SHALL 对每个执行核验所属冻结批次。页面只从同一批次的受检摘要按内置方向配对，不能选择同侧、反向或跨来源组合。

#### Scenario: Change the two sides

- **WHEN** 选择另一对策略
- **THEN** 沿用已核实摘要和当前评分口径，重置分组、分类和展开项。缺侧时只报缺口，不借用第三侧，切换不触发模型或重评
- **AND** 可按 B、C 各自的失败原因分组，展开只读取所选双方的对应题目，独立策略成绩保持不变

#### Scenario: Return from another comparison

- **WHEN** 从整轮对照进入批次，修改批次对照，再返回整轮
- **THEN** 进入时沿用整轮方向，返回时恢复原方向、口径、分组、分类和仍匹配的展开题目，旧请求不得覆盖当前选择

#### Scenario: 查询可核验的成绩与重评

- **WHEN** 所有者从结果目录查看单批或整轮成绩、切换评分口径或查看重评
- **THEN** 页面使用 `overview` 与 `round-overview` 的逐题摘要计算成绩和对照，保留 `results`、`executions`、`report`、`question` 与独立的 `result-regrade` 查询
- **AND** 已移除的 `view=result` 和 `view=compare` 返回 400。失效的执行不能参与对照，其他可核验侧仍可查看

### Requirement: Schedule and compare Semantic strategy C

BIRD Dev 评测工作台 SHALL 提供单批和整轮 C 预检、确认、暂停、继续、重评和与 A、B 的同题对照。资料凭单、模型、镜像和策略 MUST 一致，沿用单策略唯一性、显式确认、回执与题间恢复边界。

#### Scenario: Preview and confirm C

- **WHEN** 所有者从冻结批次或整轮选择 C
- **THEN** 展示本实例已发布知识的版本、各类数量、可见范围和阻塞原因。不得接受用户提交的目录或与 B 互换凭单，预检不会调用模型。单批确认时再次核实原批次的候选库快照，快照缺失或不一致时不得受理

#### Scenario: Compare Semantic results

- **WHEN** 查看 C 汇总、同题对照、分组或逐题尝试
- **THEN** 独立显示 C 的成绩、成本、知识版本和同题配对结果。

#### Scenario: 原始数据基线和追加 C

- **WHEN** 本环境知识为空或 C 绑定缺失、错绑、不可核实
- **THEN** A、B 仍能在完整 11 库上按各自资料契约运行，不读取知识。单批及整轮新增 C 均受阻，MUST NOT 回退至其他目录
- **AND** 本环境发布知识后可以向同一冻结批次追加 C，确认时核验版本，已有 C 的恢复、重评与同题比较使用原冻结资料
