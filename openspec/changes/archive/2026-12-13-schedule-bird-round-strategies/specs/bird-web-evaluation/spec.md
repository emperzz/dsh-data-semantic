## MODIFIED Requirements

### Requirement: Manage one execution per strategy within the selected batch

工作台 SHALL 在固定与抽样批次提供一致的策略选择。A 与 B 都须显式选择。单批可逐个准备和启动，已选轮次也可在单独预检后显式确认计划，授权宿主逐项准备并启动。每个批次每个策略最多新建一份成功发布的执行，MUST 复用冻结输入，不分配新题。控制、报告、重评、详情与回放 SHALL 校验所属关系和权限。

#### Scenario: Add an execution to a fixed or sampled batch

- **WHEN** 在单批入口对零执行批次选择 A 或 B，确认准备，随后显式启动
- **THEN** 只有所选策略产生执行和答题请求，重放准备请求返回同一回执，重复新建同策略不会产生第二份执行
- **AND** 可再选择另一策略，暂停、失败重试、补评分和离线重评沿用各自执行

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

### Requirement: Navigate from round results to authorized BIRD evidence

整轮总览 SHALL 显示各批次的覆盖、成绩与缺少的策略。操作者 SHALL 能按策略、差异或不可比原因进入相应批次与题目，核对两侧判定、SQL、用量、说明、尝试与 DSH 会话。仅使用当前明确目标进行控制与重试。

#### Scenario: Return to a filtered round

- **WHEN** 从指定轮次、策略或分类下钻，关闭回放、返回或刷新
- **THEN** 保留仍适用的轮次、策略、筛选和比较口径。切换范围后旧名单、进度、详情和回放不得覆盖当前选择，窄屏也可查看
- **AND** 批内修改配对口径后返回，恢复进入批次前的整轮口径、分类和仍匹配的展开题目。整轮 B 逐题页与总览均按可读 B 报告的全部分配题说明查阅分母和未覆盖范围
- **AND** 缺少策略时可定位到该批，也可进入当前轮次的策略计划。浏览、定位和预检不触发批量执行。只有明确确认计划才授权其中列明的操作，单批控制和离线重评仍须独立确认

#### Scenario: Read round summaries once and protect evidence

- **WHEN** 打开总览、切换分类和口径或展开一题
- **THEN** 整轮文件扫描与投影在宿主主线程外进行，相同上下文的重叠读取共享工作，不为比较重复扫描同一执行。分类和口径使用已读摘要，展开只取目标题详情
- **AND** 临时服务故障标明同范围上次数据过时。来源失效移除受影响成绩。401 或 403 清除受保护的报告、详情、回放及操作，授权恢复后重新读取

## ADDED Requirements

### Requirement: Preview explicit BIRD strategies on frozen round batches

所有者 SHALL 可在所选抽样轮次或全量固定范围，预检一个或多个内置策略。预检 MUST 不分配题目、不新建批次、执行或调用答题模型。页面 SHALL 标明轮次、模型、策略、批次、已有成绩、待答和待评分数、跳过与阻塞原因，以及适用的原生说明版本及库表列覆盖。预检不得接收路径、凭据或替代模型。

#### Scenario: Fill only the remaining five B batches

- **WHEN** 1,534 题按七批 200 和尾批 134 冻结，A 全部完成，B 完成前三批 600，所有者只选 B
- **THEN** 计划仅含后五批 B，预计新增答题 934 道。确认前答题请求为零，已完成 A、B 及题目归属保持不变

#### Scenario: Distinguish actionable work from coverage gaps

- **WHEN** 存在未分配、未冻结、未创建、准备中、已准备、排队、运行、暂停、中断、待评分、失败、已完成或来源损坏
- **THEN** 仅对已冻结可核实的目标提供创建、启动或显式继续，区分已有预测与待答题。已完成或运行中的作业跳过，来源损坏或不可重试的作业受阻，无可执行项时不能确认
- **AND** 可以只选 B 首跑或同时选两个策略。一个策略受阻不会改为另一个策略

### Requirement: Admit one durable BIRD round plan within its confirmed scope

宿主 MUST 绑定有时效的预检、轮次、策略、批次、执行修订、已保存工作和运行契约。所有者显式确认后，按冻结分配和内置策略顺序在现有单写者队列受理。准备失败、可重试失败、暂停和中断必须额外明确选择才可继续。已保存预测只能补评分，已完成题不能再次答题。

#### Scenario: Prevent stale or concurrent admission

- **WHEN** 确认时凭单过期、目标或配置变更、模型、快照、说明、镜像或来源不可核实，或与单批命令并发
- **THEN** 过期或冲突请求不创建任何新执行，不扩大确认范围。重复点击和相同请求重放只产生一个受理结果，不重复计费。不同参数复用请求标识被拒绝
- **AND** 排队后运行条件失效时停止受影响项，保留既有成果，已绑定 B 的执行不重新导入实时资料

#### Scenario: Keep the published checkpoint through queueing

- **WHEN** 预检后待评预测被换成另一份合法预测，或在等待模型和资料核对时目标记录发生变化
- **THEN** 确认整组失败。已受理后若题目记录失效，该执行不得为已确认有预测或已有正式成绩的题重新答题或重发评分
- **AND** 当部分现行 CSV 与已绑定资料同版，仍须验证已发布资料。没有取得消费锁的宿主不得写入计划暂停状态

#### Scenario: Monitor, pause and explicitly resume after interruption

- **WHEN** 关闭页面、某项失败、暂停计划或宿主在准备、答题及发布边界中断
- **THEN** 关页后宿主继续。可核对计划总进度和每批状态、进度及失败，保留单批控制。暂停后未开始的答题等待明确继续，活动题按题间边界结束。重启不自动发出答题请求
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
