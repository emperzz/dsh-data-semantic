## MODIFIED Requirements

### Requirement: Run managed BIRD batches independently of the browser

宿主 SHALL 持久受理启动、暂停与继续操作。已受理运行 SHALL 脱离浏览器连接，在题目边界响应暂停。每个执行的写入 MUST 满足单写者约束。重复命令及并发请求 MUST 不导致额外写者或重复发布评分。每题 MUST 沿用既有受限 DSH 答题与评分契约。

#### Scenario: Follow a run after closing the page

- **WHEN** 所有者启动跨库两题，并在答题开始后关闭浏览器页面
- **THEN** 宿主继续运行，重新进入能找到同一批次、最新进度和各题尝试
- **AND** 每题的答题端拥有各自的新会话和完整只读候选库，模型只收到对应策略允许的单题消息、固定指令和约定的工具上下文

#### Scenario: Pause at a question boundary and continue

- **WHEN** 第一题正在执行时接受暂停，并在第一题收尾后继续
- **THEN** 暂停期间不会开始第二题，继续从剩余工作恢复
- **AND** 已完成题的模型请求、预测和已发布评分均不会重做

#### Scenario: Concurrent writers and repeated actions

- **WHEN** 两个客户端同时发起操作、客户端重试同一操作，或另一进程已持有该执行写锁
- **THEN** 同一操作重放返回已有受理结果，冲突可辨认，并且同一执行在任意时刻只有一个写者

### Requirement: Compare two executions question by question

工作台 SHALL 在同一批次对照所选两种策略的执行，显示全题覆盖、可用判分的分子分母、评分口径、运行条件和按题配对结果。报告 SHALL 区分双方皆对、仅基准侧对、仅观察侧对、双方皆错，以及不可配对的原因。逐题支持核对两侧选库、SQL、诊断、耗时、token 和工具次数，可用统计须说明样本数。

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

工作台 SHALL 提供所选策略的全题对照、逐题实际返回的说明和文档查阅统计，并对双方均答对的题提供同题成本比较。查阅记录 MUST 来自相应执行与尝试的工具证据。

#### Scenario: Include unread and unsuccessful reads

- **WHEN** 一些 B 题读到说明，一些跳过、只收到空结果、读取失败、尚未运行或缺少轨迹
- **THEN** 全部题列入覆盖报告，显示实际取得有效说明的题数/分配题数、已尝试、调用过、未完成及轨迹缺失的题数。各组准确率继续使用已定义的 EX 分母
- **AND** 仅匹配本次资料版本且已传给模型的有效说明计入查阅，同题重试和重复读取只计一题
- **AND** 展开一题可核对每次尝试的请求范围、结果状态、实际返回的原文或可复原引用，并可打开该次 DSH 回放

#### Scenario: Compare cost at equal answer quality

- **WHEN** 两组的同口径结果包含双方均正确题与单侧正确题，部分 token 或耗时缺失
- **THEN** 总览保留全部分配题的两侧表现、退化与改善；双方均正确子集按指标仅用双侧均有记录的同一批题比较，并标注各指标的有效题数

### Requirement: Open a BIRD batch at its strategy overview

「查看结果」选中批次 SHALL 默认显示批次、所属轮次（如有）、题数、数据集、模型、评分口径和策略来源。A 基础工具、B 可查原生说明和 C 原生说明加题目提示 SHALL 并列展示状态、已判分与计划题数、选库准确率、选对库后的 SQL 准确率、端到端 EX、可获得的用量和适用的实际说明查阅率。每项准确率 SHALL 可查分子分母，成本包含重试并逐项列有效题数。不得把缺失数据、无有效判分或未知来源解释为错误答案、零成本或零准确率。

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
- **THEN** 批次总览、单执行报告、对照、题目详情、所涉单策略整轮报告和重评均拒绝返回成绩，说明冻结题单无法核验。直接按作业查询的重评及其成绩摘要也不得绕过检查。不得受理新的重评
- **AND** 结果目录按受影响的来源标记不可用，缓存完成时间不能跳过核验。无关批次和其他轮次可读。恢复原题单后，同一读取器刷新即恢复，不需要原始数据集、在线模型、重新评分或重启

### Requirement: Show BIRD strategy results across round batches

「查看结果」与「离线重评」SHALL 共用批次范围选择，默认整轮。「查看结果」SHALL 按轮选择，显示题集、模型、轮次标识、评分口径、范围、分配和可核验冻结题数，直接并列显示 A 基础工具、B 可查原生说明和 C 原生说明加题目提示的状态、正式覆盖、三项准确率、用量与适用的查阅统计。每个策略的完整成绩 MUST 由同一轮预定题集每题恰一个该策略的正式 EX 组成。未运行、未分配、待答题、待评分、基础设施故障、不可读取和无有效分母必须可辨。不得合并不同策略填空。

正式成绩 SHALL 以当前 EX 和批次报告规则逐题累计分子分母，零分母明示不可用。用量逐项列含重试的可用题数与合计，缺失不计零。B 和 C 的实际查阅分别须有匹配版本、确认送达的有效说明，同题只计一次，标明分母与未覆盖范围。整轮独立重评 SHALL 按单一策略取每批相应执行最近成功发布的重评，每题至多一次，进度以整轮题数为分母，准确率按实际重评结果计算。读报告 MUST 沿用所有者保护，不启动模型、不判分或改写成绩。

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

#### Scenario: Require an explicit strategy on a scored round

- **WHEN** 请求单策略正式报告或离线重评，轮次或全量固定批次已有执行
- **THEN** 必须带实际策略，缺少策略时拒绝单来源请求。零执行的单来源查询只提供分配。独立的整轮总览按轮次或固定父批次读取，不能指定任意执行组合

#### Scenario: Browse independently recorded and unavailable results

- **WHEN** 有可核实全题集覆盖的独立固定批次和部分覆盖的固定批次
- **THEN** 全量固定批次以自身为独立范围，本批各策略同属一项，不与抽样轮或其他固定批次合并。部分批次只在批次入口浏览，故障有明确反馈

#### Scenario: Detect an unavailable score in an earlier batch

- **WHEN** 一个早期批次的已发布评分暂时不可读
- **THEN** 单来源完整报告不可用。整轮总览标明故障并排除该批该侧成绩，保留其他受检结果。父题单不可核实时排除该批双方，不能继续标为完整，原位恢复后刷新可读
- **AND** 总览已发现唯一完整策略缺分时，轮次选择器不能继续以缓存完成时间标记完整。另有完整可读策略时保留其完成状态

#### Scenario: Apply one source check to all round views

- **WHEN** 某批受理记录与轮次身份、分配题号、模型、快照或冻结题单不符，或批次计划数与实际分配数不符
- **THEN** 目录标记相关来源不可用，所涉单策略整轮报告和整轮重评拒绝该来源。总览按实际分配计算范围，仅排除该批成绩，不挤占后续批次的位置
- **AND** 已占用策略的执行关联无法核实时，标为不可核实，不作为未创建策略推荐补测，不通过失效关联读取详情或控制。原位恢复后刷新可读

#### Scenario: Aggregate regrades without filling missing coverage

- **WHEN** 一轮的部分批次已有独立重评，其中一批重复重评
- **THEN** 整轮仅汇总各批对应策略最近成功的一次，展示题集覆盖和已重评明细
- **AND** 选择批次可查看该批各次重评记录，离线重评保留当前判定和原预测

### Requirement: Manage one execution per strategy within the selected batch

工作台 SHALL 在固定与抽样批次提供一致的策略选择。A、B、C 都须显式选择。单批可逐个准备和启动，已选轮次也可在单独预检后显式确认计划，授权宿主逐项准备并启动。每个批次每个策略最多新建一份成功发布的执行，MUST 复用冻结输入，不分配新题。控制、报告、重评、详情与回放 SHALL 校验所属关系和权限。

#### Scenario: Add an execution to a fixed or sampled batch

- **WHEN** 在单批入口对零执行批次选择 A、B 或 C，确认准备，随后显式启动
- **THEN** 只有所选策略产生执行和答题请求，重放准备请求返回同一回执，重复新建同策略不会产生第二份执行
- **AND** 可再选择其他策略，暂停、失败重试、补评分和离线重评沿用各自执行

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

### Requirement: Compare matched BIRD questions across frozen batches of one round

工作台 SHALL 仅在同一轮同一冻结题单内按题号匹配所选两侧，再跨批汇总。不得跨轮次、题集版本、抽样模型配置或数据库快照拼接成绩。比较 SHALL 沿用所选方向，默认 B 相对 A，分别列出各自有效题和双方可比题的正确率、覆盖、四种结果及不可比原因，明确条件差异、混合或未知版本。净变化为仅观察侧对数减仅基准侧对数后除以可比题数，以百分点展示，零可比时不可用。

#### Scenario: Reverse the apparent direction under unequal coverage

- **WHEN** A 各自答对 5/8、B 答对 2/4，在四道可比题中 A 答对 1 道、B 答对 2 道
- **THEN** 同时看到各自正确率、可比题正确率和 B 相对 A 净增 25 个百分点，剩余四题可按原因定位
- **AND** 双方均正确的题按输入、输出、工具和耗时分别取两侧都有完整记录的题，标明实际样本数

#### Scenario: Change the comparison basis

- **WHEN** 在当前 EX 和原版 BIRD EX 之间切换，存在不同评分版本、缺失原版值或原版已完成但当前 EX 为空的题
- **THEN** 当前只比可核实的同版本判定。原版仅要求两侧有可核实的原版判定。各自有效、配对、分类、成本和逐题展示随口径更新，正式覆盖与成绩保持原样
- **AND** 已发布的评分版本未知时，即使当前 EX 为空也显示版本未知及不可比原因，不将待评分题当作未知版本

#### Scenario: Inspect coverage gaps without filling in answers

- **WHEN** 仍有未分配题、未冻结批次、未测策略、执行中断、暂停或不可读
- **THEN** 总题数、可比数、四种结果和各类缺口可核对，缺口不计错题或零费用，未分配不捏造题号，可定位缺失策略对应的批次

### Requirement: Analyze matched BIRD results by group

整轮与批次 SHALL 在同题差异中按目标库、难度、题目有无 evidence、指定策略的当前正式失败原因或支持原生说明的策略的查阅状态分组。每个维度 MUST 覆盖所选范围一次。只在同一冻结批次按题号配对后累计，组内明示口径、方向、可比与总数、改善、退化、不可比、双方可比正确数及净变化。净变化以可比数为分母。用量 SHALL 逐项仅取同口径双方都对且两侧完整的样本，显示有效数、合计和观察侧减基准侧的差值。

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
- **AND** 说明分组仅描述观察结果，不推断收益或因果。改变配对口径不改写诊断证据

### Requirement: Drive BIRD selection and reporting from built-in strategies

工作台 SHALL 以同一组内置策略确定可选项、顺序、预检要求、执行身份、正式进度、统计与下钻。比较方向 MUST 由明确的策略对确定。内置 A、B、C，按声明顺序以较早一侧为基准。未知策略和不符合策略要求的凭单 MUST 拒绝。

#### Scenario: Reuse a frozen round with an extended built-in definition

- **WHEN** 扩展内置定义，并在原 A/B 控制库已有批次上准备一份新增策略执行
- **THEN** 原题单、快照、原执行及判分保持，新增执行可独立启动、统计、定向对照和重评，同策略不可重复创建。不提供测试入口
- **AND** 扩展内置集合只放宽已识别的现行策略取值约束，保留各版已有的可空性、外键和索引。无法确认原有约束时写前拒绝，扩展中断时回滚

#### Scenario: Bind a description preview to its intended strategy

- **WHEN** 从策略入口预检原生说明或使用现行 B 的预检请求
- **THEN** 预检只允许需要原生说明的内置策略。凭单、确认和执行准备的策略须一致。已有未注明策略的原生说明预检只适用于 B

### Requirement: Keep BIRD group coverage available without readable summaries

进入整轮或冻结批次 SHALL 可直接选择分组，即使没有执行或没有可读摘要。原生说明查阅 SHALL 按具备能力的每个对照侧分别提供，相关预检失败信息不得误指另一策略。

#### Scenario: Enter an empty or wholly unreadable scope

- **WHEN** 首次查看零执行、部分未分配或没有可读摘要的范围
- **THEN** 保留未运行或来源故障提示和可核实的冻结题号。按实际范围列出缺口，不虚构题目、分数、判分分母、净变化或成本。选择分组不发起额外请求或操作
- **AND** 抽样批次的分配凭据失效时，零执行总览也不得提供冻结题号或策略创建入口。准备中的批次按未冻结列示

#### Scenario: Distinguish two description-capable sides

- **WHEN** 隔离夹具中对照双方均可查阅说明且同一题查阅状态不同
- **THEN** 能按任一侧的实际查阅情况独立分组。B 和 C 可同时核对，原有 B 查阅入口继续可用

### Requirement: Preview explicit BIRD strategies on frozen round batches

所有者 SHALL 可在所选抽样轮次或全量固定范围，预检一个或多个内置策略。预检 MUST 不分配题目、不新建批次、执行或调用答题模型。页面 SHALL 标明轮次、模型、策略、批次、已有成绩、待答和待评分数、跳过与阻塞原因，以及适用的原生说明版本及库表列覆盖。预检不得接收路径、凭据或替代模型。

#### Scenario: Fill only the remaining five B batches

- **WHEN** 1,534 题按七批 200 和尾批 134 冻结，A 全部完成，B 完成前三批 600，所有者只选 B
- **THEN** 计划仅含后五批 B，预计新增答题 934 道。确认前答题请求为零，已完成 A、B 及题目归属保持不变

#### Scenario: Distinguish actionable work from coverage gaps

- **WHEN** 存在未分配、未冻结、未创建、准备中、已准备、排队、运行、暂停、中断、待评分、失败、已完成或来源损坏
- **THEN** 仅对已冻结可核实的目标提供创建、启动或显式继续，区分已有预测与待答题。已完成或运行中的作业跳过，来源损坏或不可重试的作业受阻，无可执行项时不能确认
- **AND** 可以只选 C 首跑或同时选多个策略。一个策略受阻不会改为另一个策略

## ADDED Requirements

### Requirement: Run and inspect C on a frozen batch or round

工作台 SHALL 在单批、整轮允许独立预检和显式运行 C。原生说明按 B 的规则预检、版本绑定与查阅计量，策略凭单不可互换。已有 A、B 可继续使用，C 可独立暂停、续跑、回放和离线重评。

#### Scenario: Add C to an existing selection

- **WHEN** 在有效 A/B 批次或所属轮次添加 C，或仅在新批次运行 C
- **THEN** 不分配新题、不重复创建执行，不重答其他策略。可单独查看 C 的正式成绩、成本和说明查阅
- **AND** B 的预检不得准备 C，反之亦然。资料失效时不得回退或请求模型

#### Scenario: Inspect hint availability without disclosing the list

- **WHEN** 操作者在批次或整轮按题目提示分组或展开一题
- **THEN** 对照按冻结题目是否有非空 evidence 分组，空白归无提示，缺摘要单列。单侧可读时仍可分组，分母、净变化和用量沿用同题规则
- **AND** 摘要不携带提示全文。仅授权的 C 单题详情可核对经脱敏的本题提示或无提示状态，未答题不声称已传给模型

### Requirement: Select a matched comparison in the workbench

单批和整轮 SHALL 默认 B 相对 A，可切换 C 相对 A、C 相对 B。所选方向 MUST 统一约束统计、成本、分组、缺口、分类、详情与回放。服务端拒绝同侧、反向或跨冻结来源的比较。

#### Scenario: Change the two sides

- **WHEN** 选择另一对策略
- **THEN** 沿用已核实摘要和当前评分口径，重置分组、分类和展开项。缺侧时只报缺口，不借用第三侧，切换不触发模型或重评
- **AND** 可按 B、C 各自的查阅情况和失败原因分组，展开只读取所选双方的对应题目，独立策略成绩保持不变

#### Scenario: Return from another comparison

- **WHEN** 从整轮对照进入批次，修改批次对照，再返回整轮
- **THEN** 进入时沿用整轮方向，返回时恢复原方向、口径、分组、分类和仍匹配的展开题目，旧请求不得覆盖当前选择
