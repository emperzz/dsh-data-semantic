## MODIFIED Requirements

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
- **THEN** 批次总览、单执行报告、题目详情和重评均拒绝返回成绩，说明冻结题单无法核验。整轮总览排除该批，成绩和对照不计入该批的任何一侧。直接按作业查询的重评及其成绩摘要也不得绕过检查。不得受理新的重评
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

### Requirement: Select a matched comparison in the workbench

单批和整轮 SHALL 默认 B 相对 A，可切换 C 相对 A、C 相对 B。所选方向 MUST 统一约束统计、成本、分组、缺口、分类、详情与回放。宿主 SHALL 对每个执行核验所属冻结批次。页面只从同一批次的受检摘要按内置方向配对，不能选择同侧、反向或跨来源组合。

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
