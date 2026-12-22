## MODIFIED Requirements

### Requirement: Open a BIRD batch at its strategy overview

「查看结果」选中批次 SHALL 默认显示批次、所属轮次（如有）、题数、数据集、模型、评分口径和策略来源。A 基础工具、B 额外文本资料和 C 本地 Semantic 知识 SHALL 并列展示状态、已判分与计划题数、选库准确率、选对库后的 SQL 准确率、端到端 EX、可获得的用量和适用的原生说明或知识查阅统计。每项准确率 SHALL 可查分子分母，成本包含重试并逐项列有效题数。不得把缺失数据、无有效判分或未知来源解释为错误答案、零成本或零准确率。

#### Scenario: Open an empty or partially executed batch

- **WHEN** 只冻结题单、只运行 B、只运行 A，或执行处于准备、暂停、中断或故障状态
- **THEN** 各策略的状态清晰可辨，未运行的策略无冒用成绩，可查看已有结果与缺失说明，仍可按原规则单独准备尚未创建的策略
- **AND** 无执行不读取虚构的执行报告，不产生模型调用或判分
- **AND** 真实报告中分母为零的准确率展示实际分子、分母和无有效题提示，不显示零准确率。没有执行时保持无成绩

#### Scenario: Read a paired result without selecting an execution

- **WHEN** 同一批次的 A、B 各有一份可核实的执行，无论谁先运行或各自判分多少
- **THEN** 默认按 B 相对 A 展示双方各自有效题与同口径可比题的分子分母、仅 B 对、仅 A 对、双方对、双方错、不可比及其原因，净变化以可比题为分母，零可比时无变化率
- **AND** 可核对条件差异、实际查阅和双方均正确的同题成本，切换当前 EX 与原版 BIRD EX 时按对应口径重算同题统计

#### Scenario: Isolate unreadable executions

- **WHEN** 一侧的执行计划或逐题记录无法读取，包括已完成执行缺失正式 EX
- **THEN** 单侧读取故障有提示且不遮蔽另一侧，已占用但关联失效的策略不显示为未创建，刷新可恢复，不同冻结来源不可配对，运行或暂停中的部分成绩仍可查看

#### Scenario: Verify the frozen parent on every report read

- **WHEN** 固定或抽样批次已发布执行和成绩，磁盘上的冻结题单丢失、被替换、变为链接或不再匹配控制库冻结摘要
- **THEN** 批次总览、单执行报告、题目详情和重评均拒绝返回成绩，说明冻结题单无法核验。整轮总览排除该批，成绩和对照不计入该批的任何一侧。直接按作业查询的重评及其成绩摘要也不得绕过检查。不得受理新的重评
- **AND** 结果目录按受影响的来源标记不可用，缓存完成时间不能跳过核验。无关批次和其他轮次可读。恢复原题单后，同一读取器刷新即恢复，不需要原始数据集、在线模型、重新评分或重启

### Requirement: Show BIRD strategy results across round batches

「查看结果」与「离线重评」SHALL 共用批次范围选择，默认整轮。「查看结果」SHALL 按轮选择，显示题集、模型、轮次标识、评分口径、范围、分配和可核验冻结题数，直接并列显示 A 基础工具、B 额外文本资料和 C 本地 Semantic 知识的状态、正式覆盖、三项准确率、用量与适用的查阅统计。每个策略的完整成绩 MUST 由同一轮预定题集每题恰一个该策略的正式 EX 组成。未运行、未分配、待答题、待评分、基础设施故障、不可读取和无有效分母必须可辨。不得合并不同策略填空。

正式成绩 SHALL 以当前 EX 和批次报告规则逐题累计分子分母，零分母明示不可用。用量逐项列含重试的可用题数与合计，缺失不计零。B 的说明查阅须有匹配版本、确认送达的有效说明，同题只计一次，标明分母与未覆盖范围。整轮独立重评 SHALL 按单一策略取每批相应执行最近成功发布的重评，每题至多一次，进度以整轮题数为分母，准确率按实际重评结果计算。读报告 MUST 沿用所有者保护，不启动模型、不判分或改写成绩。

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

### Requirement: Browse managed BIRD batches in the configured evaluation store

「语义工作台 → 评测」 SHALL 仅从当前管理目录读取冻结批次和所属执行，以稳定的批次 ID 和执行 ID 定位。列表和详情 MUST 受 DSH 所有者认证保护。浏览器不得提供报告路径。读取不改变批次或发起答题、评分和重评。

#### Scenario: Refuse incompatible evaluation storage without migration

- **WHEN** 登记包含外部旧批次、存有批次记录却没有控制库，或控制库使用旧策略定义（包括原 A/B/C 与 A/B/C/D）、含多余的 graded 列、缺少策略非空约束或父批次外键，或存在无绑定执行
- **THEN** 宿主明确拒绝启用，不升级、清空、改写旧记录或启动作业。现用登记可省略 `legacyBatches` 或保留空数组。

#### Scenario: Check required control and sampling structures before any write

- **WHEN** 已有运行盘缺少控制或抽样必需表、字段（包括 `execution_links.plan_digest`）、主键或单写者唯一约束、外键数据不一致，或定义与现行结构不符
- **THEN** 在更改日志模式、建表、开启消费或恢复作业之前以只读方式拒绝，返回不支持该运行盘的诊断，控制库字节与目录清单保持原样
- **AND** 合法空目录或空白数据库可初始化，现行 A/B/C 控制库可以重开并保留设置、轮次、批次、执行及判分，不依赖逐题结果文件可用或联网

#### Scenario: Refuse requests outside the operator boundary

- **WHEN** 未认证浏览器或非所有者身份访问评测接口，或所有者请求未登记的 ID、直接路径、路径穿越或已换成链接的批次记录
- **THEN** 宿主拒绝请求，且不披露路径、参考答案、轨迹、凭据或未授权批次的存在

#### Scenario: Handle absence and incompatible records

- **WHEN** 实例尚未配置评测、尚未生成批次，或某个管理批次缺失、尚未发布或格式无法读取
- **THEN** 页面区分该状态并给出可理解的反馈，其他可用批次仍可浏览
- **AND** 已移动的批次不会被自动迁移或重绑发现 ID

### Requirement: Manage one execution per strategy within the selected batch

工作台 SHALL 在固定与抽样批次提供一致的策略选择。A、B、C 都须显式选择。单批可逐个准备和启动，已选轮次也可在单独预检后显式确认计划，授权宿主逐项准备并启动。每个批次每个策略最多新建一份成功发布的执行，MUST 复用冻结输入，不分配新题。控制、报告、重评、详情与回放 SHALL 校验所属关系和权限。

#### Scenario: Add an execution to a fixed or sampled batch

- **WHEN** 在单批入口对零执行批次选择 A、B 或 C，确认准备，随后显式启动
- **THEN** 只有所选策略产生执行和答题请求，重放准备请求返回同一回执，重复新建同策略不会产生第二份执行
- **AND** 可再选择其他策略，暂停、失败重试、补评分和离线重评沿用各自执行

#### Scenario: Replay only an identical preparation request

- **WHEN** 同一请求 ID 在当前宿主或重启后再次准备执行
- **THEN** A、B、C 都按动作、批次、明确策略和预检 ID 核对回执，A 的预检 ID 为空。全部一致才返回原作业
- **AND** 更换策略或凭单、沿用未绑定策略的旧请求 ID 均返回冲突，不新增执行，不影响原批次和执行回查

#### Scenario: Keep controls and evidence associated with the active selection

- **WHEN** 两次执行包含相同题号和尝试序号，操作者切换运行状态、详情、回放或离线重评
- **THEN** 所示内容、控制动作和重评来源都匹配所选执行，旧响应不得覆盖当前选择
- **AND** 跨批次错配标识、直接路径及非所有者请求被拒绝

#### Scenario: Keep an unacknowledged command bound to its original target

- **WHEN** 启动、暂停、继续或重评提交后回执不确定，随后切换到另一执行、批次、页面或重新载入
- **THEN** 显示未决动作和原批次、策略及执行标识，只有在原操作页面重新核实原目标后才可由操作者显式重试。重试复用原请求 ID、动作、目标与原参数，绝不自动重放或改绑
- **AND** 无执行的生成与准备命令标明预检或批次和拟建策略。授权失效时隐藏受保护内容和重试入口，恢复授权后仍须匹配原目标

#### Scenario: Recover an execution whose source is temporarily unavailable

- **WHEN** 执行目录已发布且准备作业尚未结算，宿主重启时所属批次暂时不可读取
- **THEN** 宿主 MUST 保留执行 ID 和策略占用，标明受阻并拒绝重复创建，恢复原目录后同一执行可显式继续，重启本身不发起答题
- **AND** 若能确认中断发生在执行目录发布前，该策略仍可重新准备

### Requirement: Analyze matched BIRD results by group

整轮与批次 SHALL 在同题差异中按目标库、难度、题目有无 evidence、指定策略的当前正式失败原因、B 的说明查阅或 C 的知识查阅状态分组。每个维度 MUST 覆盖所选范围一次。只在同一冻结批次按题号配对后累计，组内明示口径、方向、可比与总数、改善、退化、不可比、双方可比正确数及净变化。净变化以可比数为分母。用量 SHALL 逐项仅取同口径双方都对且两侧完整的样本，显示有效数、合计和观察侧减基准侧的差值。

#### Scenario: Compare unequal batches and coverage

- **WHEN** 一轮按 3、4、1 题分批，A 正式正确 5/8，B 为 2/4，四道可比题中当前 A 对 1 题、B 对 2 题，原版 A 对 0 题、B 对 2 题
- **THEN** 各维度组内四格、缺口和有效用量可合回总计。当前 EX 净增 25 个百分点，切换原版后净增 50 个百分点，正式成绩不变
- **AND** 单批使用同样算法，真实零值计入，少一侧记录的指标剔除该题，零样本不展示零成本或差值

#### Scenario: Retain gaps without inventing scores or metadata

- **WHEN** 某组缺一侧、零可比、来源损坏、未知版本、尚未分配或没有可读题目摘要
- **THEN** 保留可核实侧及不可比原因，零可比无净变化率。缺少分组依据的范围单列，不推断题号、目标或判定。损坏父题单排除双方，损坏执行仅排除该侧
- **AND** 已发布状态与当前 EX 矛盾的执行不能进入组内成绩、比较或详情。允许已产生原版判定后当前列映射失败的合法记录

#### Scenario: Relate changes to observed diagnostics

- **WHEN** 查看任一侧的失败原因或 B 查阅情况，且存在重试、空结果、未送达、版本不匹配、未尝试和未创建执行
- **THEN** 正式原因标明策略和当前口径。确认收到有效说明按题计一次，另列未调用、调用无有效结果、有效结果未确认送达、未知、尚未运行、无覆盖和不可核实。没有送达确认不推断传输失败
- **AND** 已保存预测的答题尝试号断档或类型不符时，不能把剩余记录当完整成本。保留能核实的有效送达，缺失轨迹不能判为未调用
- **AND** 提示和查阅分组仅描述观察结果，不把整体策略差异单独归因于提示或说明。改变配对口径不改写诊断证据

### Requirement: Drive BIRD selection and reporting from built-in strategies

工作台 SHALL 以同一组内置策略确定可选项、顺序、预检要求、执行身份、正式进度、统计与下钻。比较方向 MUST 由明确的策略对确定。仅内置 A、B、C，按声明顺序以较早一侧为基准。未知策略和不符合策略要求的凭单 MUST 拒绝。

#### Scenario: Add C to a current store with existing results

- **WHEN** 在现行控制库有 A 或 B 成绩的批次准备 C
- **THEN** 原题单、快照、原执行及判分保持，C 可独立启动、统计、定向对照和重评，同策略不可重复创建

#### Scenario: Bind a description preview to its intended strategy

- **WHEN** 请求原生说明预检、确认执行或准备已受理的执行
- **THEN** 原生说明预检只允许明确指定 B，知识预检只允许 C，缺少策略或指定 D 时拒绝。凭单、确认和准备的策略须一致，旧凭单缺少策略时要求重新预检，不发布执行或请求答题

### Requirement: Keep BIRD group coverage available without readable summaries

进入整轮或冻结批次 SHALL 可直接选择分组，即使没有执行或没有可读摘要。说明或知识查阅 SHALL 按具备能力的每个对照侧分别提供，相关预检失败信息不得误指另一策略。

#### Scenario: Enter an empty or wholly unreadable scope

- **WHEN** 首次查看零执行、部分未分配或没有可读摘要的范围
- **THEN** 保留未运行或来源故障提示和可核实的冻结题号。按实际范围列出缺口，不虚构题目、分数、判分分母、净变化或成本。选择分组不发起额外请求或操作
- **AND** 抽样批次的分配凭据失效时，零执行总览也不得提供冻结题号或策略创建入口。准备中的批次按未冻结列示

#### Scenario: Distinguish description and knowledge reads

- **WHEN** 对照 B 与 C 且同一题查阅状态不同
- **THEN** 能按任一侧的实际查阅情况独立分组。B 计说明查阅，C 计知识查阅

### Requirement: Preview explicit BIRD strategies on frozen round batches

所有者 SHALL 可在所选抽样轮次或全量固定范围，预检一个或多个内置策略。预检 MUST 不分配题目、不新建批次、执行或调用答题模型。页面 SHALL 标明轮次、模型、策略、批次、已有成绩、待答和待评分数、跳过与阻塞原因，以及适用的 B 原生说明版本、库表列覆盖和本题提示规则或 C 的 Semantic 版本与各类文档数。预检不得接收路径、凭据或替代模型。

#### Scenario: Fill only the remaining five B batches

- **WHEN** 1,534 题按七批 200 和尾批 134 冻结，A 全部完成，B 完成前三批 600，所有者只选 B
- **THEN** 计划仅含后五批 B，预计新增答题 934 道。确认前答题请求为零，已完成 A、B 及题目归属保持不变

#### Scenario: Distinguish actionable work from coverage gaps

- **WHEN** 存在未分配、未冻结、未创建、准备中、已准备、排队、运行、暂停、中断、待评分、失败、已完成或来源损坏
- **THEN** 仅对已冻结可核实的目标提供创建、启动或显式继续，区分已有预测与待答题。已完成或运行中的作业跳过，来源损坏或不可重试的作业受阻，无可执行项时不能确认
- **AND** 可以只选 C 首跑或同时选多个策略。一个策略受阻不会改为另一个策略

### Requirement: Select a matched comparison in the workbench

单批和整轮 SHALL 默认 B 相对 A，仅可切换 C 相对 A、C 相对 B。比较反映策略整体差异，MUST NOT 分别归因于说明或提示。所选方向 MUST 统一约束统计、成本、分组、缺口、分类、详情与回放。宿主 SHALL 对每个执行核验所属冻结批次。页面只从同一批次的受检摘要按内置方向配对，不能选择同侧、反向或跨来源组合。

#### Scenario: Change the two sides

- **WHEN** 选择另一对策略
- **THEN** 沿用已核实摘要和当前评分口径，重置分组、分类和展开项。缺侧时只报缺口，不借用第三侧，切换不触发模型或重评
- **AND** 可按 B、C 各自的查阅情况和失败原因分组，展开只读取所选双方的对应题目，独立策略成绩保持不变

#### Scenario: Return from another comparison

- **WHEN** 从整轮对照进入批次，修改批次对照，再返回整轮
- **THEN** 进入时沿用整轮方向，返回时恢复原方向、口径、分组、分类和仍匹配的展开题目，旧请求不得覆盖当前选择

#### Scenario: 查询可核验的成绩与重评

- **WHEN** 所有者从结果目录查看单批或整轮成绩、切换评分口径或查看重评
- **THEN** 页面使用 `overview` 与 `round-overview` 的逐题摘要计算成绩和对照，保留 `results`、`executions`、`report`、`question` 与独立的 `result-regrade` 查询
- **AND** 已移除的 `view=result` 和 `view=compare` 返回 400。失效的执行不能参与对照，其他可核验侧仍可查看

## ADDED Requirements

### Requirement: Preview and run text strategy B on a frozen batch or round

工作台 SHALL 在单批和整轮提供 B 执行预检，说明可按需查阅原生说明且随题提供本题非空 evidence，展示资料版本、库表列覆盖与诊断，以及拟运行条件，已选择 A 时可对照其条件。所有者 SHALL 可确认有效版本并显式执行。预检、准备及查看资料 MUST 不调用模型。

#### Scenario: Run only B on a sampled batch

- **WHEN** 在没有任何执行的抽样批次预检并确认 B，随后显式启动
- **THEN** 只创建 B，模型仅收到 B 契约，无 A 记录、调用或占位成绩
- **AND** 无有效资料、确认前资料变化或绑定版本损坏时阻止相应操作，绝不回退 A

#### Scenario: Add B after a completed A

- **WHEN** 所有者选择已完成 A 的批次，预检说明并确认 B，随后启动模型
- **THEN** B 使用同一题单、数据库映射和快照，此前的 A 仍可查看。批次显示两份独立结果和各自执行条件

#### Scenario: Inspect hint availability without disclosing the list

- **WHEN** 操作者在批次或整轮按题目提示分组或展开一题
- **THEN** 对照按冻结题目是否有非空 evidence 分组，空白归无提示，缺摘要单列。单侧可读时仍可分组，分母、净变化和用量沿用同题规则
- **AND** 摘要不携带提示全文。仅授权的 B 单题详情可核对经脱敏的本题提示或无提示状态，未答题不声称已传给模型

### Requirement: Schedule and compare Semantic strategy C

BIRD Dev 评测工作台 SHALL 提供单批和整轮 C 预检、确认、暂停、继续、重评和与 A、B 的同题对照。资料凭单、模型、镜像和策略 MUST 一致，沿用单策略唯一性、显式确认、回执与题间恢复边界。

#### Scenario: Preview and confirm C

- **WHEN** 所有者从冻结批次或整轮选择 C
- **THEN** 展示本实例已发布知识的版本、各类数量、可见范围和阻塞原因。不得接受用户提交的目录或与 B 互换凭单，预检不会调用模型。单批确认时再次核实原批次的候选库快照，快照缺失或不一致时不得受理

#### Scenario: Compare Semantic reads

- **WHEN** 查看 C 汇总、同题对照、分组或逐题尝试
- **THEN** 独立显示 C 的成绩、成本、知识版本与查阅统计。可区分已送达的检索命中与完整定义、无有效结果、未确认送达、未调用和轨迹未知
- **AND** 原生说明查阅与知识查阅按对应策略分别展示，按题去重，查阅不代表 SQL 一定采纳了知识。回执缺失、类型或对象与请求不一致时标记未知

#### Scenario: 原始数据基线和追加 C

- **WHEN** 本环境知识为空或 C 绑定缺失、错绑、不可核实
- **THEN** A、B 仍能在完整 11 库上按各自资料契约运行，不读取知识。单批及整轮新增 C 均受阻，MUST NOT 回退至其他目录
- **AND** 本环境发布知识后可以向同一冻结批次追加 C，确认时核验版本，已有 C 的恢复、重评与同题比较使用原冻结资料

## REMOVED Requirements

### Requirement: Preview and run native-document B on a fixed batch

**Reason**: 策略编号及其输入边界已经调整。
**Migration**: 以新版 Preview and run text strategy B on a frozen batch or round 为准。旧记录保留原位，不迁移。

### Requirement: Run and inspect C on a frozen batch or round

**Reason**: 策略编号及其输入边界已经调整。
**Migration**: 改用额外文本策略 B。旧记录保留原位，不迁移。

### Requirement: Schedule and compare Semantic strategy D

**Reason**: 策略编号及其输入边界已经调整。
**Migration**: 以新版 Schedule and compare Semantic strategy C 为准。旧记录保留原位，不迁移。
