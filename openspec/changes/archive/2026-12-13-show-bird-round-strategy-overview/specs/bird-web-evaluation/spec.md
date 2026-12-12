## RENAMED Requirements

- FROM: `### Requirement: Show a single strategy across BIRD round batches`
- TO: `### Requirement: Show BIRD strategy results across round batches`

## MODIFIED Requirements

### Requirement: Open a BIRD batch at its strategy overview

「查看结果」选中批次 SHALL 默认显示批次、所属轮次（如有）、题数、数据集、模型、评分口径和策略来源。A 基础工具与 B 可查原生说明 SHALL 并列展示状态、已判分与计划题数、选库准确率、选对库后的 SQL 准确率、端到端 EX、可获得的用量和适用的实际说明查阅率。每项准确率 SHALL 可查分子分母，成本包含重试并逐项列有效题数。不得把缺失数据、无有效判分或未知来源解释为错误答案、零成本或零准确率。

#### Scenario: Open an empty or partially executed batch

- **WHEN** 只冻结题单、只运行 B、只运行 A，或执行处于准备、暂停、中断或故障状态
- **THEN** 两种策略的状态清晰可辨，未运行一侧无冒用成绩，可查看已有结果与缺失说明，仍可按原规则单独准备尚未创建的策略
- **AND** 无执行不读取虚构的执行报告，不产生模型调用或判分
- **AND** 真实报告中分母为零的准确率展示实际分子、分母和无有效题提示，不显示零准确率。没有执行时保持无成绩

#### Scenario: Read a paired result without selecting an execution

- **WHEN** 同一批次的 A、B 各有一份可核实的执行，无论谁先运行或各自判分多少
- **THEN** 自动按 B 相对 A 展示双方各自有效题与同口径可比题的分子分母、仅 B 对、仅 A 对、双方对、双方错、不可比及其原因，净变化以可比题为分母，零可比时无变化率
- **AND** 可核对条件差异、实际查阅和双方均正确的同题成本，切换当前 EX 与原版 BIRD EX 时按对应口径重算同题统计

#### Scenario: Isolate unreadable executions

- **WHEN** 一侧的执行计划或逐题记录无法读取，包括已完成执行缺失正式 EX
- **THEN** 单侧读取故障有提示且不遮蔽另一侧，已占用但关联失效的策略不显示为未创建，刷新可恢复，不同冻结来源不可配对，运行或暂停中的部分成绩仍可查看

#### Scenario: Verify the frozen parent on every report read

- **WHEN** 固定或抽样批次已发布执行和成绩，磁盘上的冻结题单丢失、被替换、变为链接或不再匹配控制库冻结摘要
- **THEN** 批次总览、单执行报告、对照、题目详情、所涉单策略整轮报告和重评均拒绝返回成绩，说明冻结题单无法核验。直接按作业查询的重评及其成绩摘要也不得绕过检查。不得受理新的重评
- **AND** 结果目录按受影响的来源标记不可用，缓存完成时间不能跳过核验。无关批次和其他轮次可读。恢复原题单后，同一读取器刷新即恢复，不需要原始数据集、在线模型、重新评分或重启

### Requirement: Show BIRD strategy results across round batches

「查看结果」与「离线重评」SHALL 共用批次范围选择，默认整轮。「查看结果」SHALL 按轮选择，显示题集、模型、轮次标识、评分口径、范围、分配和可核验冻结题数，直接并列显示 A 基础工具与 B 可查原生说明的状态、正式覆盖、三项准确率、用量与适用的查阅统计。每个策略的完整成绩 MUST 由同一轮预定题集每题恰一个该策略的正式 EX 组成。未运行、未分配、待答题、待评分、基础设施故障、不可读取和无有效分母必须可辨。不得合并不同策略填空。

正式成绩 SHALL 以当前 EX 和批次报告规则逐题累计分子分母，零分母明示不可用。用量逐项列含重试的可用题数与合计，缺失不计零。B 的实际查阅须有匹配版本、确认送达的有效说明，同题只计一次，标明分母与未覆盖范围。整轮独立重评 SHALL 按单一策略取每批相应执行最近成功发布的重评，每题至多一次，进度以整轮题数为分母，准确率按实际重评结果计算。读报告 MUST 沿用所有者保护，不启动模型、不判分或改写成绩。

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
- **THEN** 默认仍显示最近完成且可读的那轮，两种策略分别标识完整性，显式选择进行中的轮次后刷新保持该轮
- **AND** 无完整可读结果时可查看首轮或最近进行中的轮次，已有 B 时无需先创建 A

#### Scenario: Browse a round before its first execution

- **WHEN** 首轮已有冻结题单，尚无任何策略执行
- **THEN** 目录与总览显示轮次标识、已分配数、总题数和已冻结的有序题号，明示未运行、无成绩
- **AND** 不产生 A 或 B、预测、判分、重评或答题调用。若另有完整可读成绩，仍优先显示最近完成的一轮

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
- **THEN** 全量固定批次以自身为独立范围，A 和 B 同属一项，不与抽样轮或其他固定批次合并。部分批次只在批次入口浏览，故障有明确反馈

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

## ADDED Requirements

### Requirement: Compare matched BIRD questions across frozen batches of one round

工作台 SHALL 仅在同一轮同一冻结题单内按题号匹配 A 与 B，再跨批汇总。不得跨轮次、题集版本、抽样模型配置或数据库快照拼接成绩。比较 SHALL 固定为 B 相对 A，分别列出各自有效题和双方可比题的正确率、覆盖、四种结果及不可比原因，明确条件差异、混合或未知版本。净变化为仅 B 对数减仅 A 对数后除以可比题数，以百分点展示，零可比时不可用。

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

### Requirement: Navigate from round results to authorized BIRD evidence

整轮总览 SHALL 显示各批次的覆盖、成绩与缺少的策略。操作者 SHALL 能按策略、差异或不可比原因进入相应批次与题目，核对两侧判定、SQL、用量、说明、尝试与 DSH 会话。仅使用当前明确目标进行控制与重试。

#### Scenario: Return to a filtered round

- **WHEN** 从指定轮次、策略或分类下钻，关闭回放、返回或刷新
- **THEN** 保留仍适用的轮次、策略、筛选和比较口径。切换范围后旧名单、进度、详情和回放不得覆盖当前选择，窄屏也可查看
- **AND** 批内修改配对口径后返回，恢复进入批次前的整轮口径、分类和仍匹配的展开题目。整轮 B 逐题页与总览均按可读 B 报告的全部分配题说明查阅分母和未覆盖范围
- **AND** 缺少策略时可定位到该批，准备、启动、重试和离线重评仍须按已有入口显式进行，不触发批量操作

#### Scenario: Read round summaries once and protect evidence

- **WHEN** 打开总览、切换分类和口径或展开一题
- **THEN** 整轮文件扫描与投影在宿主主线程外进行，相同上下文的重叠读取共享工作，不为比较重复扫描同一执行。分类和口径使用已读摘要，展开只取目标题详情
- **AND** 临时服务故障标明同范围上次数据过时。来源失效移除受影响成绩。401 或 403 清除受保护的报告、详情、回放及操作，授权恢复后重新读取
