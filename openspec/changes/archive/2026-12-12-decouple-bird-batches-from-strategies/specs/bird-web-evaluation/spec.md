## MODIFIED Requirements

### Requirement: Preview and create a fixed BIRD batch

工作台 SHALL 让所有者从已登记的数据集和模型选择有序题号。在创建前 SHALL 展示题数和可发现候选库数，冻结后 SHALL 允许零执行，选择策略并准备执行后才可单独启动模型。创建与验证 MUST 不请求模型。批次操作接口 MUST NOT 接收宿主路径、模型接口地址、镜像或凭据。

#### Scenario: Prepare two questions across different databases

- **WHEN** 所有者选择已配置的 BIRD Dev 和模型，并按指定顺序选择两个不同目标库的有效题号
- **THEN** 预检显示 2 题和 11 个候选库，创建后出现固定顺序的批次和策略选择入口，执行列表为空，批次本身不可启动
- **AND** 在显式启动前模型请求数为零

#### Scenario: Reject invalid, stale or unconfigured inputs

- **WHEN** 题号为空、重复、越界或数据集不完整，或者模型、数据集或预检内容已失效
- **THEN** 宿主报告可理解的错误，且不会产生可启动的无效批次或请求模型
- **AND** 浏览已有结果仍可用

### Requirement: Run managed BIRD batches independently of the browser

宿主 SHALL 持久受理启动、暂停与继续操作。已受理运行 SHALL 脱离浏览器连接，在题目边界响应暂停。每个执行的写入 MUST 满足单写者约束。重复命令及并发请求 MUST 不导致额外写者或重复发布评分。每题 MUST 沿用既有受限 DSH 答题与评分契约。

#### Scenario: Follow a run after closing the page

- **WHEN** 所有者启动跨库两题，并在答题开始后关闭浏览器页面
- **THEN** 宿主继续运行，重新进入能找到同一批次、最新进度和各题尝试
- **AND** 每题的答题端拥有各自的新会话和完整只读候选库，模型只收到所选题干、固定指令和约定的 SQLite 工具上下文

#### Scenario: Pause at a question boundary and continue

- **WHEN** 第一题正在执行时接受暂停，并在第一题收尾后继续
- **THEN** 暂停期间不会开始第二题，继续从剩余工作恢复
- **AND** 已完成题的模型请求、预测和已发布评分均不会重做

#### Scenario: Concurrent writers and repeated actions

- **WHEN** 两个客户端同时发起操作、客户端重试同一操作，或另一进程已持有该执行写锁
- **THEN** 同一操作重放返回已有受理结果，冲突可辨认，并且同一执行在任意时刻只有一个写者

### Requirement: Manually run a randomly sampled batch for a BIRD evaluation round

工作台 SHALL 让实例所有者为数据集和模型设置每批题数，手动确认抽样生成批次。轮次 SHALL 与题集内容、数据库快照及模型配置的组合绑定。宿主 SHALL 每轮随机排列固定题号集合，按顺序从尚未分配的题目取样。预检 SHALL 显示预计抽样题数及本轮可分配数。抽样确认 MUST 仅冻结批次，不创建执行或授权答题。

#### Scenario: Run sampled batches with an adjustable question count

- **WHEN** 所有者确认有效预检，等待首批冻结后修改每批题数并手动确认下一批
- **THEN** 即使首批零执行或执行尚未判完，下一批按新题数跳过已分配题，首批题号及顺序保持不变
- **AND** 预检和生成均不发起模型答题请求，两批都可留空

#### Scenario: Finish a round and start the next one manually

- **WHEN** 题集有 1,534 题，每批 200 题，所有者依次确认八批
- **THEN** 前七批各 200 题，最后一批 134 题，题号同轮互斥，页面标明分配完毕且各策略各自显示已判分数
- **AND** 最后一批冻结后再次手动确认才创建新轮，旧轮仍可继续执行

#### Scenario: Keep evaluation coverage separate by input version and model

- **WHEN** 切换模型、题集版本或快照版本
- **THEN** 新输入使用独立轮次，原轮次、已分配题及进度仍可查询

#### Scenario: Keep the resolved model configuration bound through execution

- **WHEN** 新抽样批次冻结后，同名同路由模型的调用配置变化，包括在 B 预检后、执行准备中或已发布执行开始下一题前变化
- **THEN** 宿主 MUST 对照轮次冻结的完整模型配置，拒绝不匹配的执行发布或新答题请求，提示恢复原配置，不为不匹配的答题增加判分
- **AND** 恢复原配置后，未发布的策略可重新准备，已发布的执行可显式继续。已保存预测的补评分、历史查阅及独立固定批次按原契约处理

### Requirement: Recover and display sampled round progress without duplicate allocation

宿主 SHALL 在同一事务中保存轮次顺序、分配、批次受理与回执。上批冻结前 MUST 阻止后续分配。页面 SHALL 区分已分配题数与各策略在轮次、批次的已判分数。每个策略仅对其已发布 EX 为零或一的题计一次。

#### Scenario: Reject conflicting previews and replay the same request safely

- **WHEN** 两个客户端确认相同位置的预检，或客户端重放确认请求
- **THEN** 仅受理一次分配，重放得到原回执，冲突或过期提示重新预检

#### Scenario: Recover a reservation without starting a model

- **WHEN** 准备失败或宿主在计划发布前后退出
- **THEN** 未冻结时可按原分配重试，已发布时核验恢复为冻结状态，两者均不启动答题

#### Scenario: Restore allocations and reconcile a partial batch after interruption

- **WHEN** 某执行暂停、发生基础设施故障或在判分发布后尚未更新进度时退出
- **THEN** 同一题的独立执行按自己的发布记录恢复，待评分、基础设施失败和离线重评不增加任何策略的已判分数

#### Scenario: Retry an unavailable grade checkpoint on demand

- **WHEN** 正式评分已落盘但记账前中断，重启时父目录暂不可读，随后恢复原目录
- **THEN** 后续读取轮次进度或成绩时 SHALL 按需复核未成功核对的执行，补记缺少的 EX，目录、进度和报告一致
- **AND** 不要求再重启或答题，不改写已有预测和评分，不反复扫描已成功核对的历史执行

### Requirement: Native DSH model routes for BIRD evaluation

工作台 SHALL 从宿主 DSH 的模型目录提供可选择的模型。新登记使用 DSH 提供商和模型引用。策略执行 MUST 记录解析后的调用控制与答题镜像，并通过宿主 DSH 模型服务执行调用。答题容器 MUST 保持受限会话和只读候选库，模型凭据 MUST 留在宿主。宿主 SHALL 启动答题容器并处理 DSH 原生模型流。worker MUST 按题请求答题，在收到最终证据后持久化与评分。独立 CLI 提供离线评分、查询、导出与重评。

#### Scenario: DSH configured model drives a new batch

- **WHEN** 实例所有者选中具有显式输出上限的宿主 DSH 模型并为批次创建及启动执行
- **THEN** 评测使用该模型及 DSH 解析的输出上限，容器仅获得答题所需配置和模型流

#### Scenario: Evaluation worker exits while the host answers

- **WHEN** worker 在单题请求尚未结束时退出
- **THEN** 宿主取消该请求，继续时根据已记录的容器身份核验其退出状态
- **AND** 同一批次的已发布预测及评分保持可恢复

#### Scenario: Model call returns a truncated response

- **WHEN** DSH 报告模型输出达到上限
- **THEN** 逐题记录显示可重试的模型故障及原始终止原因

#### Scenario: Retire independently configured model execution

- **WHEN** 操作者尝试用原来的供应商地址、密钥或协议提交模型运行
- **THEN** 工作台仅接受已配置的 DSH 模型引用，离线评分和报告可独立运行

### Requirement: Show a complete BIRD evaluation across execution batches

工作台 SHALL 在「查看结果」与「离线重评」复用同一个范围选择框，默认选择整轮。整轮 SHALL 默认指向最近完成的可读评测，无完整评测时可展示正在进行的轮次。页面 SHALL 只呈现所选范围的一份报告，包含进度、准确率与逐题记录。完整评测覆盖预先确定的完整题集，每题恰有一个该策略正式 EX 判分，分配完毕或多个策略合计覆盖不得视作完成。独立批次只有能核实完整题集覆盖时才可作为整轮。选库准确率、选对库后的 SQL 准确率和端到端准确率 SHALL 沿用批次口径，逐题合计分子和分母。整体报告标明评测标识与进度，混合版本须标明。

整轮正式报告 SHALL 标明单一策略或历史原执行，按持久化归属组织逐题记录，详情和回放定位到实际执行。历史补跑保留原有批次入口。整轮重评报告 SHALL 使用相同来源各执行最近成功发布的独立重评，每题至多一次。进度 SHALL 以该轮题集总量为分母，准确率 SHALL 使用实际重评结果。选择批次时，离线重评 SHALL 展示该批的重评报告和记录入口。已有单批发起操作仍可用。读取报告 MUST 沿用所有者保护，且不得请求模型或重新判分。读取失败 SHALL 有明确反馈。

#### Scenario: Publish the same scores as one batch and as multiple batches

- **WHEN** 两轮以相同的正式逐题判分覆盖相同题集，其中一轮拆成不同大小的多个批次
- **THEN** 两轮三项准确率的分子和分母分别相同

#### Scenario: Switch between round and batch reports

- **WHEN** 操作者打开查看结果或离线重评，随后切换到一批并返回整轮
- **THEN** 页面依次展示整轮、所选批次、整轮的一份进度、准确率与逐题报告
- **AND** 整轮逐题详情可读取相应策略的执行记录

#### Scenario: Keep sources separate when strategies cover different batches

- **WHEN** 两批分别只测 A 和 B，且均已重评
- **THEN** 两种来源各自只覆盖一批，均无完整轮次成绩，重评也不混用
- **AND** 在另一批补齐 B 后可查询完整的 B 报告，A 的成绩保持原样

#### Scenario: Keep the completed result while the next round is still running

- **WHEN** 上一轮完整判分，下一轮仍在进行
- **THEN** 默认整轮报告仍显示上一轮成绩
- **AND** 首轮未完成时可查看该轮进度以及已分配题目的记录

#### Scenario: Browse a round before its first execution

- **WHEN** 首轮已有冻结题单，尚无任何策略执行
- **THEN** 整轮目录与详情 SHALL 显示轮次标识、已分配数、总题数和已冻结的有序题号，明示未运行、无成绩
- **AND** 不产生 A 或 B、预测、判分、重评或答题调用。若另有完整可读成绩，仍优先显示最近完成的一份

#### Scenario: Check availability on each catalog refresh

- **WHEN** 上次已查过完成时间，刷新时最新完整轮次的执行计划暂时不可读
- **THEN** 目录将它标记为不可用，默认选择上一份完整可读报告。显式选中时提示故障，恢复后可读
- **AND** 完成时间可缓存，轮询无需重新扫描所有历史逐题文件

#### Scenario: Preserve original links when a historical round gains new batches

- **WHEN** 旧轮次已有原执行，升级后新增批次并运行 A 和 B
- **THEN** 旧整轮和重评链接仍定位到包含历史原执行的 A 来源。全新多策略轮次缺少策略时拒绝歧义请求
- **AND** 整轮报告和重评页头始终显示短号和已知策略，即使只有一个来源

#### Scenario: Browse independently recorded and unavailable results

- **WHEN** 有可核实覆盖的独立批次、范围不可核实的历史批次或读取故障
- **THEN** 可核实的独立批次可作为整轮，其他批次可从批次入口浏览，读取故障有明确反馈

#### Scenario: Detect an unavailable score in an earlier batch

- **WHEN** 操作者已打开整轮报告，一个早期批次的已发布评分暂时不可读
- **THEN** 工作台在刷新后标明整体结果不可用，恢复读取后重新显示报告

#### Scenario: Aggregate regrades without filling missing coverage

- **WHEN** 一轮的部分批次已有独立重评，其中一批重复重评
- **THEN** 整轮仅汇总各批最近成功的一次，展示题集覆盖和已重评明细
- **AND** 选择批次可查看该批各次重评记录，常规离线重评保留当前判定，显式错题修正发布更新后的当前判定

### Requirement: Manage executions within the selected BIRD batch

工作台 SHALL 在固定与抽样批次提供一致的策略选择。A 与 B 都须显式选择、准备并单独启动。每个批次每个策略最多新建一份成功发布的执行，MUST 复用冻结输入，不分配新题。控制、报告、重评、详情与回放 SHALL 校验所属关系和权限。

#### Scenario: Add an execution to a fixed or sampled batch

- **WHEN** 对零执行批次选择 A 或 B，确认准备，随后显式启动
- **THEN** 只有所选策略产生执行和答题请求，重放准备请求返回同一回执，重复新建同策略不会产生第二份执行
- **AND** 可再选择另一策略，暂停、失败重试、补评分和离线重评沿用各自执行

#### Scenario: Keep controls and evidence associated with the active selection

- **WHEN** 两次执行包含相同题号和尝试序号，操作者切换运行状态、详情、回放或离线重评
- **THEN** 所示内容、控制动作和重评来源都匹配所选执行，旧响应不得覆盖当前选择
- **AND** 跨批次错配标识、直接路径及非所有者请求被拒绝

#### Scenario: Recover an execution whose source is temporarily unavailable

- **WHEN** 执行目录已发布且准备作业尚未结算，宿主重启时所属批次暂时不可读取
- **THEN** 宿主 MUST 保留执行 ID 和策略占用，标明受阻并拒绝重复创建，恢复原目录后同一执行可显式继续，重启本身不发起答题
- **AND** 若能确认中断发生在执行目录发布前，该策略仍可重新准备

#### Scenario: Read historical repetitions

- **WHEN** 旧批次保留原执行和同策略补跑
- **THEN** 保留各自原 ID、记录、比较和重评入口，原轮次成绩保持可追溯

### Requirement: Preview and run native-document B on a fixed batch

工作台 SHALL 在已有批次提供 B 执行预检，展示资料版本、库表列覆盖与诊断，以及拟运行条件，已选择 A 时可对照其条件。所有者 SHALL 可确认有效版本并显式执行。预检、准备及查看资料 MUST 不调用模型。

#### Scenario: Run only B on a sampled batch

- **WHEN** 在没有任何执行的抽样批次预检并确认 B，随后显式启动
- **THEN** 只创建 B，模型仅收到 B 契约，无 A 记录、调用或占位成绩
- **AND** 无有效资料、确认前资料变化或绑定版本损坏时阻止相应操作，绝不回退 A

#### Scenario: Add B after a completed A

- **WHEN** 所有者选择已完成 A 的批次，预检说明并确认 B，随后启动模型
- **THEN** B 使用同一题单、数据库映射和快照，历史 A 可复用；批次显示两份独立结果和各自执行条件
