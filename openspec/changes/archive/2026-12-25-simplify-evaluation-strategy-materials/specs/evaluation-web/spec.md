## MODIFIED Requirements

### Requirement: Preview and run text strategy B on a frozen batch or round

工作台 SHALL 在单批和整轮提供 B 执行预检，说明可按需查阅原生说明，仅 BIRD Dev 随题提供本题非空 evidence，展示当前库表列覆盖与诊断，以及拟运行条件，已选择 A 时可对照其条件。所有者 SHALL 可确认创建并显式启动。预检、准备及查看资料 MUST 不调用模型。

#### Scenario: Run only B on a sampled batch

- **WHEN** 在没有任何执行的抽样批次预检并确认 B，随后显式启动
- **THEN** 只创建 B，模型仅收到 B 契约，无 A 记录、调用或占位成绩
- **AND** 无有效说明时阻止 B 新答题，有效修订允许继续，绝不回退 A

#### Scenario: Add B after a completed A

- **WHEN** 所有者选择已完成 A 的批次，预检说明并确认 B，随后启动模型
- **THEN** B 使用同一题单、数据库映射和快照，此前的 A 仍可查看。批次显示两份独立结果和各自执行条件

#### Scenario: Inspect hint availability without disclosing the list

- **WHEN** 操作者在批次或整轮按题目提示分组或展开一题
- **THEN** 对照按冻结题目是否有非空 evidence 分组，空白归无提示，缺摘要单列。单侧可读时仍可分组，分母、净变化和用量沿用同题规则
- **AND** 摘要不携带提示全文。仅授权的 B 单题详情可核对经脱敏的本题提示或无提示状态，未答题不声称已传给模型

### Requirement: Manage one execution per strategy within the selected batch

工作台 SHALL 在固定与抽样批次提供一致的策略选择。A、B、C 都须显式选择。单批统一预检并确认创建，准备后单独启动，已选轮次也可在单独预检后显式确认计划，授权宿主逐项准备并启动。每个批次每个策略最多新建一份成功发布的执行，MUST 复用冻结输入，不分配新题。控制、报告、重评、详情与回放 SHALL 校验所属关系和权限。

#### Scenario: Add an execution to a fixed or sampled batch

- **WHEN** 在单批入口对零执行批次选择 A、B 或 C，核对预检的运行条件和适用资料，确认创建，随后显式启动
- **THEN** 只有所选策略产生执行和答题请求，重放准备请求返回同一回执，重复新建同策略不会产生第二份执行
- **AND** 可再选择其他策略，暂停、失败重试、补评分和离线重评沿用各自执行

#### Scenario: Replay only an identical preparation request

- **WHEN** 同一请求 ID 在当前宿主或重启后再次准备执行
- **THEN** A、B、C 都按动作、批次、明确策略和预检 ID 核对回执。全部一致才返回原作业
- **AND** 更换策略或预检 ID、沿用未绑定策略的旧请求 ID 均返回冲突，不新增执行，不影响原批次和执行回查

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

### Requirement: Drive selection and reporting from built-in strategies

工作台 SHALL 以同一组内置策略确定可选项、顺序、预检要求、执行身份、正式进度、统计与下钻。比较方向 MUST 由明确的策略对确定。仅内置 A、B、C，按声明顺序以较早一侧为基准。未知策略和不符合策略要求的预检 MUST 拒绝。

#### Scenario: Add C to a current store with existing results

- **WHEN** 在现行控制库有 A 或 B 成绩的批次准备 C
- **THEN** 原题单、快照、原执行及判分保持，C 可独立启动、统计、定向对照和重评，同策略不可重复创建

#### Scenario: Check the selected execution before creation

- **WHEN** 请求单批执行预检、确认创建或准备已受理的执行
- **THEN** 三种策略共用执行预检入口。必须明确指定内置策略，核对预检与确认、准备的批次、策略、模型和镜像。拒绝路径、资料版本、缺失或未知策略，不发布不匹配的执行或请求答题

### Requirement: Preview explicit strategies on frozen round batches

所有者 SHALL 可在所选抽样轮次或全量固定范围，预检一个或多个内置策略。预检 MUST 不分配题目、不新建批次、执行或调用答题模型。页面 SHALL 标明轮次、模型、策略、批次、已有成绩、待答和待评分数、跳过与阻塞原因，以及适用的 B 原生说明库表列覆盖和本题提示规则或 C 的各类已发布文档数。预检不得接收路径、凭据或替代模型。

#### Scenario: Fill only the remaining five B batches

- **WHEN** 1,534 题按七批 200 和尾批 134 冻结，A 全部完成，B 完成前三批 600，所有者只选 B
- **THEN** 计划仅含后五批 B，预计新增答题 934 道。确认前答题请求为零，已完成 A、B 及题目归属保持不变

#### Scenario: Distinguish actionable work from coverage gaps

- **WHEN** 存在未分配、未冻结、未创建、准备中、已准备、排队、运行、暂停、中断、待评分、失败、已完成或来源损坏
- **THEN** 仅对已冻结可核实的目标提供创建、启动或显式继续，区分已有预测与待答题。已完成或运行中的作业跳过，来源损坏或不可重试的作业受阻，无可执行项时不能确认
- **AND** 可以只选 C 首跑或同时选多个策略。一个策略受阻不会改为另一个策略

### Requirement: Admit one durable round plan within its confirmed scope

宿主 MUST 绑定有时效的预检、轮次、策略、批次、执行修订、已保存工作和运行契约。所有者显式确认后，按冻结分配和内置策略顺序在现有单写者队列受理。准备失败、可重试失败、暂停和中断必须额外明确选择才可继续。已保存预测只能补评分，已完成题不能再次答题。

#### Scenario: Prevent stale or concurrent admission

- **WHEN** 确认时凭单过期、目标或快照不可核实、待答题的模型、镜像或所需资料不可用，或与单批命令并发
- **THEN** 过期或冲突请求不创建任何新执行，不扩大确认范围。重复点击和相同请求重放只产生一个受理结果，不重复计费。不同参数复用请求标识被拒绝
- **AND** 排队后运行条件失效时停止受影响项，保留既有成果。说明或知识的有效修订不改变已确认目标

#### Scenario: Keep the published checkpoint through queueing

- **WHEN** 预检后待评预测被换成另一份合法预测，或在等待模型和资料核对时目标记录发生变化
- **THEN** 确认整组失败。已受理后若题目记录失效，该执行不得为已确认有预测或已有正式成绩的题重新答题或重发评分
- **AND** 没有取得消费锁的宿主不得写入计划暂停状态

#### Scenario: Monitor, pause and explicitly resume after interruption

- **WHEN** 关闭页面、某项失败、暂停计划或宿主在准备、答题及发布边界中断
- **THEN** 关页后宿主继续。按受理作业显示计划总进度及计划答题和仅补评分数量。分别显示每批执行当前判分进度与作业状态及失败，保留单批控制。暂停后未开始的答题等待明确继续，活动题按题间边界结束。重启不自动发出答题请求
- **AND** 只重试明确选择的剩余工作。已发布执行和预测复用原身份，真正未发布才可重新准备。回执不确定须手动用原目标重试

#### Scenario: Protect the selected round during planning

- **WHEN** 在计划中切换轮次、授权失效、服务暂时故障或已知来源失效
- **THEN** 过期响应不能控制其他轮次，未授权时清除受保护内容，来源失效不得沿旧摘要确认。进度不另行轮询每批或批量读取题目证据

#### Scenario: Replay a confirmed plan while the consumer is offline

- **WHEN** 计划已经事务受理，消费 worker 退出但宿主仍持有可读的控制库
- **THEN** 相同请求返回原计划回执，异参复用拒绝，未受理请求报告后台不可用。回查不重启 worker、不重放模型作业

#### Scenario: Refresh progress without projecting the private job payload on the host

- **WHEN** 同一轮存在带逐题检查点的大量历史作业，多个页面同时查进度或所有者暂停当前计划
- **THEN** 同一观测共享报告读取，宿主轮询不逐次加载并解析历史作业正文。进度只投影计划身份、数量及当前状态，暂停仍在单个写事务内核实活动作业
- **AND** 固定批计划的首次实际派发须核实完整模型绑定，每轮工具交互单独准备调用，配置漂移时中止。仅补评分不准备模型调用

#### Scenario: Retain the model check for alternate adapters

- **WHEN** 固定批计划使用原生 DSH 模型或未承诺在派发时核验配置的适配器
- **THEN** 原生首个调用只准备一次，后续工具轮各自核验。其他适配器继续在 worker 侧检查。抽样轮次保留专门的配置漂移诊断

### Requirement: Schedule and compare Semantic strategy C

独立评测工作台 SHALL 提供单批和整轮 C 预检、确认、暂停、继续、重评和与 A、B 的同题对照。模型、镜像和策略 MUST 一致，沿用单策略唯一性、显式确认、回执与题间恢复边界。

#### Scenario: Preview and confirm C

- **WHEN** 所有者从冻结批次或整轮选择 C
- **THEN** 展示本实例已发布知识的各类数量、可见范围和阻塞原因。不得接受用户提交的目录或与 B 互换执行预检，预检不会调用模型。单批确认时再次核实原批次的候选库快照，快照缺失或不一致时不得受理

#### Scenario: Compare Semantic results

- **WHEN** 查看 C 汇总、同题对照、分组或逐题尝试
- **THEN** 独立显示 C 的成绩、成本和同题配对结果。

#### Scenario: 原始数据基线和追加 C

- **WHEN** 本环境知识为空或知识根缺失、错绑、不可核实
- **THEN** A、B 仍能在该数据集的全部候选库上按各自资料契约运行，不读取知识。单批及整轮新增 C 均受阻，MUST NOT 回退至其他目录
- **AND** 本环境发布知识后可以向同一冻结批次追加 C，新答题查询当时已发布的知识，补评分、重评与同题比较不依赖当前知识

### Requirement: 单批与计划校验新增 C 的维护范围

宿主 SHALL 在单批及整轮有 C 新答题的预检、确认及答题前核验受管题集与知识资料，沿用现有所有者权限、受理、重试和恢复规则。浏览器不得提供划分、比例或资料路径。

#### Scenario: 授权变化后确认

- **WHEN** 单批或整轮预检通过，确认之前数据库授权或累计开放发生变化
- **THEN** 按当前累计开放记录检查抄录。有效知识修订或授权记录变化不使预检失效。抄录或题集错配阻止受理
- **AND** 作业不保存资料版本。题间新增抄录、未结算变更或失效来源时，停止该执行的新答题并说明原因

## ADDED Requirements

### Requirement: 按待办工作检查答题条件

单批及整轮 SHALL 仅对需要新答题的策略要求有效资料和可用的在线模型及镜像。MUST 保持题单、快照、已有工作核验及单写者边界。

#### Scenario: 只有待评分预测

- **WHEN** B 或 C 已有预测，原生说明或知识失效且在线模型不可用
- **THEN** 整轮预检显示零次答题和实际待评分数。可显式继续补评分、独立重评、浏览成绩与回放，不请求答题、不改变预测或已发布成绩

#### Scenario: 同一执行既有待答题也有待评分

- **WHEN** 缺少可用答题资料、镜像或在线模型，前题尚无预测，后题有待评分的预测
- **THEN** 单批继续仍可补评已有预测。整轮预检列出新答题阻塞原因及仅补评分数量，允许明确选择继续。只授权补评分后即使答题条件恢复也不得新增答题，检查点仍覆盖原执行。后续作业完成其他题目不计作历史计划已完成工作

#### Scenario: 同轮策略独立检查

- **WHEN** 只有 B 缺少有效说明或只有 C 知识不可用
- **THEN** 仅阻塞该策略待答题项，仍可对其余可执行项预检并明确确认。保留预计调用数、待评分数和阻塞诊断
