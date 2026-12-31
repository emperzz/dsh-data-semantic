# evaluation-web Specification

## Purpose

让 DSH 实例所有者在语义工作台生成冻结批次，按策略执行 SQL 评测，从汇总策略表现和同题变化进入批次，核对逐题差异与答题证据，并用独立选定的模型复核业务答案。
## Requirements
### Requirement: Display current evaluation progress and question diagnostics

工作台 SHALL 按评测批次的逐题判定汇总，显示计划数、已发布数、有 EX1 数、未完成数和基础设施失败数。切换判定方法保留原执行进度与选库统计。三项准确率 SHALL 显示分子和分母，分母为零时显示不可用。选库准确率以有已发布评分的题目为分母，以选中目标库的题目为分子。选对库后的 SQL 准确率以选对库且所选方法有判定的题目为分母。端到端准确率以所有在所选方法下有判定的题目为分母。两个 SQL 指标的分子均为对应集合中该方法计为正确的题目。单策略报告 SHALL 按目标库、难度或原始划分及可用的维护集归属共同确定统计范围。判定和失败原因只筛选逐题明细。逐题列表、同题对照和详情 SHALL 优先以中文展示所选方法的结论，不显示 EX 分值。操作者可展开题干、预测与目标库、预测与参考 SQL、尝试、诊断及已有用量。可用的答题过程 SHALL 从 DSH 会话记录加载。

#### Scenario: Observe progress while a batch runs

- **WHEN** 操作者打开工作台正在运行的批次，宿主先后发布一题预测与评分
- **THEN** 页面在刷新后逐步显示已保存的预测与已发布评分，未完成题及无 EX 的基础设施失败可与答错区分
- **AND** 未结束的尝试显示其记录状态，只有持有可信运行状态时才显示正在执行

#### Scenario: Show denominators with mixed outcomes

- **WHEN** 同一批次含选错库、选对库但 SQL 错误、基础设施失败、未完成或缺失用量
- **THEN** 页面按以上口径汇总，区分基础设施失败、答错和未完成，明确标示缺失的准确率或用量
- **AND** 多项筛选取交集，展开记录以文本呈现 SQL，无匹配时显示空态

#### Scenario: Restore the selected report after a transient failure

- **WHEN** 在已选批次上刷新临时失败，之后宿主恢复可读
- **THEN** 页面标示上次数据已过时，恢复后更新当前批次并保留适用的筛选和详情选择
- **AND** 认证失效时清除受保护的详情

#### Scenario: Return to an earlier sampled batch from the results page

- **WHEN** 同一评测范围已有多个完成的批次，操作者正在查看最新批次
- **THEN** 「评测批次」显示各工作台批次的创建时间和批次短号，操作者可选回较早的批次
- **AND** 页面显示所选批次的统计和逐题详情，查看过程不会触发模型请求或重新判分

#### Scenario: 切换判定方法核对同一题

- **WHEN** EX0 判错而 EX1 判对，操作者切换判定方法
- **THEN** 首行显示所选方法和中文结论，次行显示另一方法和中文结论，每种 EX 只出现一次。选复核时以复核为主，保留两种 EX
- **AND** 缺失的判定不推断为错误，仍可查看未完成状态和具体失败原因

#### Scenario: 缩小统计范围再查找明细

- **WHEN** 在单批或汇总的逐题结果中组合选择维护集归属、目标库和 BIRD 难度或 KaggleDBQA 原始划分
- **THEN** 这些条件同级，按交集更新题数、有效判定数、三项准确率、用量、复核结论计数和逐题记录，整体进度不变
- **AND** 按判定或失败原因查找题目时保留范围统计。范围为空时显示无样本，不能回退到全量统计

### Requirement: Configure evaluation from the workbench

仅独立评测工作台 SHALL 在评测未配置时显示「评测设置」。只有 DSH 实例所有者 SHALL 能读取和保存设置。所有者 SHALL 能查看当前受管数据集的就绪情况，并通过宿主 DSH 模型目录选取已配置的模型。宿主和 Worker MUST 从本检出的受管目录解析题集、候选库与说明，不采纳历史路径。宿主 MUST 在保存前校验题集、库覆盖和所选模型路由，并显示题数和候选库数。设置接口 MUST 仅接收设置版本、模型选项标识和可选的并行题数，响应不得披露凭据值，保存过程不得调用模型。

#### Scenario: Configure a fresh instance through the browser

- **WHEN** 所有者在尚无登记文件的评测实例中使用已就绪的受管数据集并选择可解析的 DSH 模型
- **THEN** 保存显示题数和库数，运行模型页面立即出现相应选择，且宿主重启后仍可读取
- **AND** 此时上游模型请求数为零

#### Scenario: Reject invalid or concurrently changed settings

- **WHEN** 请求来自未授权浏览器，或传入自选路径、资源未就绪、缺失或损坏的数据库、无效模型路由、额外模型地址或过期设置版本
- **THEN** 宿主拒绝保存并保留原登记、已发布批次和报告

#### Scenario: Save settings alongside an existing registry

- **WHEN** 所有者在已有本环境登记的评测实例保存选定模型
- **THEN** 保留本环境已有的现行模型登记和固定运行目录，拒绝跨环境运行根

#### Scenario: Match only current DSH registrations

- **WHEN** 选择与现行登记提供商和模型相同的 DSH 路由
- **THEN** 复用该登记 ID 和配对的每批题数。新路由使用其自身的 DSH 标识
- **AND** 非 DSH 模型登记必须拒绝，不继承或覆盖原模型

#### Scenario: Retry after an unavailable run directory

- **WHEN** 评测运行目录不可用导致设置无法启用，随后宿主目录恢复可写且用户重试
- **THEN** 首次失败会说明原因，重试保存后可以立即预检并创建批次

#### Scenario: 正式宿主已有旧登记

- **WHEN** 正式工作台启动时存在旧登记、环境变量覆盖或历史任务
- **THEN** 显示评测环境和数据集管理入口，不提供批次、报告和设置的读写服务，不创建评测后台或恢复旧任务，保留历史文件

#### Scenario: 保存环境的并行题数

- **WHEN** 所有者设置并行题数
- **THEN** 仅允许 1 至 8 的整数，未配置为 1，非法值拒绝保存，重启保留设置
- **AND** 单批与跨批计划在各策略作业实际开始或继续时读取设置，运行中不动态改变上限

### Requirement: Preview and create a fixed batch

工作台 SHALL 让所有者从已登记的数据集和模型选择有序题号。在创建前 SHALL 展示题数和可发现候选库数，冻结后 SHALL 允许零执行，选择策略并准备执行后才可单独启动模型。创建与验证 MUST 不请求模型。批次操作接口 MUST NOT 接收宿主路径、模型接口地址、镜像或凭据。

#### Scenario: Prepare two questions across different databases

- **WHEN** 所有者选择已配置的 BIRD Dev 和模型，并按指定顺序选择两个不同目标库的有效题号
- **THEN** 预检显示 2 题和 11 个候选库，创建后出现固定顺序的批次和策略选择入口，执行列表为空，批次本身不可启动
- **AND** 在显式启动前模型请求数为零

#### Scenario: Reject invalid, stale or unconfigured inputs

- **WHEN** 题号为空、重复、越界或数据集不完整，或者模型、数据集或预检内容已失效
- **THEN** 宿主报告可理解的错误，且不会产生可启动的无效批次或请求模型
- **AND** 浏览已有结果仍可用

### Requirement: Run managed batches independently of the browser

宿主 SHALL 持久受理启动、暂停与继续操作。已受理运行 SHALL 脱离浏览器连接，在题目边界响应暂停。每个执行的写入 MUST 满足单写者约束。重复命令及并发请求 MUST 不导致额外写者或重复发布评分。每题 MUST 沿用既有受限 DSH 答题与评分契约。

#### Scenario: Follow a run after closing the page

- **WHEN** 所有者启动跨库两题，并在答题开始后关闭浏览器页面
- **THEN** 宿主继续运行，重新进入能找到同一批次、最新进度和各题尝试
- **AND** 每题的答题端拥有各自的新会话和完整只读候选库，模型只收到对应策略允许的单题消息、固定指令和约定的工具上下文

#### Scenario: Pause at a question boundary and continue

- **WHEN** 并行题数为 1 且第一题正在执行时接受暂停，并在第一题收尾后继续
- **THEN** 暂停期间不会开始第二题，继续从剩余工作恢复
- **AND** 已完成题的模型请求、预测和已发布评分均不会重做

#### Scenario: Concurrent writers and repeated actions

- **WHEN** 两个客户端同时发起操作、客户端重试同一操作，或另一进程已持有该执行写锁
- **THEN** 同一操作重放返回已有受理结果，冲突可辨认，并且同一执行在任意时刻只有一个写者

#### Scenario: 多题在途时暂停

- **WHEN** 多题正在运行，所有者查看进度并暂停单批或跨批计划
- **THEN** 单批和跨批计划进度显示正在处理的题号，跨批计划只在活动作业上显示对应题号，暂停受理后不再领取新题，已领取题可独立完成，全部收尾后才结算
- **AND** 每题只清理自身容器。中断后须显式继续，重发模型请求前逐一核验并清理该执行的残留容器，不能确认时阻止新请求。即使答题也发生故障，作业仍优先提示未能确认容器停止

### Requirement: Recover tasks from durable state and recorded checkpoints

宿主 SHALL 在重启后显示已保存的批次、控制状态与可恢复的中断信息。涉及模型的中断任务 SHALL 等待所有者显式继续。恢复 SHALL 使用批次现有的发布边界和尝试记录。基础设施失败 MUST 与答错区分。

#### Scenario: Resume after a host exit with saved work

- **WHEN** 宿主在答题中、在发布预测后或在发布评分时退出并重新启动
- **THEN** 可重新打开同一批次，看到真实的已发布记录和仍待处理的工作
- **AND** 继续时优先恢复完整评分或补评已保存预测，只有无已保存预测的待答题可以创建新的答题尝试

#### Scenario: Block unsafe resume and report infrastructure failure

- **WHEN** 续跑遇到外部写者、无法确认旧答题容器已停止、模型故障或不匹配的批次运行契约或快照
- **THEN** 页面显示等待或失败原因，保留原有工作与可审计尝试
- **AND** 不会把基础设施失败计作答错，也不会放行不安全的模型答题

### Requirement: Reuse versioned database snapshots across workbench batches

工作台宿主 SHALL 按候选库内容在评测运行目录内发布版本化的只读快照。同一数据集、同一版本的受管批次 SHALL 引用同一套已发布的完整候选库快照。宿主 MUST 校验源数据及共享版本，确保并发请求、重试和宿主重启均使用完整发布的快照。浏览器 SHALL 继续通过登记选项创建批次。

#### Scenario: Share unchanged databases between batches

- **WHEN** 所有者基于同一套候选库创建两个不同题目清单的管理批次
- **THEN** 两个计划绑定同一个共享快照版本，且各自记录所选题及独立结果
- **AND** 运行目录只保留该版本的一份持久数据库文件

#### Scenario: Publish a new version after the source changes

- **WHEN** 已登记源库内容发生变更，且所有者重新预检并创建批次
- **THEN** 新批次绑定对应的新快照版本
- **AND** 历史批次在答题、续跑和复核时继续使用原数据库快照版本

#### Scenario: Recover shared snapshot preparation

- **WHEN** 多个批次请求同一新版本，或宿主在该版本发布前后退出
- **THEN** 重试后只发布一个完整版本，批次仅在快照可校验时进入可启动状态
- **AND** 预检与快照准备阶段不请求模型

### Requirement: Manually run a randomly sampled batch for an evaluation round

工作台 SHALL 让实例所有者为数据集和模型设置每批题数，手动确认抽样生成批次。每组题集内容、数据库快照、模型登记标识及解析后的模型配置 SHALL 只有一份抽样分配。宿主 SHALL 按输入随机排列固定题号集合，按顺序从尚未分配的题目取样。预检 SHALL 显示预计抽样题数及剩余可分配数。抽样确认 MUST 仅冻结批次，不创建执行或授权答题。

#### Scenario: Run sampled batches with an adjustable question count

- **WHEN** 所有者确认有效预检，等待首批冻结后修改每批题数并手动确认下一批
- **THEN** 即使首批零执行或执行尚未判完，下一批按新题数跳过已分配题，首批题号及顺序保持不变
- **AND** 预检和生成均不发起模型答题请求，两批都可留空

#### Scenario: Stop sampling after assignment

- **WHEN** 题集有 1,534 题，每批 200 题，所有者依次确认八批
- **THEN** 前七批各 200 题，最后一批 134 题，各批题号互不重复，页面标明分配完毕且各策略各自显示已判分数
- **AND** 分配完毕即停用抽样，预检拒绝重复分配，过期确认不能新增批次。即使尚未执行或已经初始化结果也只能沿原题单执行

#### Scenario: 拒绝同一输入的重复分配

- **WHEN** 打开同一输入已有多份抽样分配的控制库
- **THEN** 按不受支持的记录拒绝打开，不迁移、合并或选择其中一份

#### Scenario: Keep evaluation coverage separate by input version and model

- **WHEN** 切换模型、题集版本或快照版本
- **THEN** 新输入使用独立抽样范围，原抽样范围、已分配题及进度仍可查询

#### Scenario: Keep the resolved model configuration bound through execution

- **WHEN** 新抽样批次冻结后，同名同路由模型的调用配置变化，包括在 B 预检后、执行准备中或已发布执行开始下一题前变化
- **THEN** 宿主 MUST 对照抽样范围冻结的所选模型调用配置，拒绝不匹配的执行发布或新答题请求，提示恢复原配置，不为不匹配的答题增加判分
- **AND** 恢复原配置后，未发布的策略可重新准备，已发布的执行可显式继续。已保存预测的补评分、历史查阅及独立固定批次按原契约处理

#### Scenario: 同一供应商的无关模型变更

- **WHEN** 添加、删除、重排其他模型，修改显示名称，或仅显式列出原先隐式使用的内置模型，所选模型的调用配置保持相同
- **THEN** pi-ai 评测 MUST 复用原抽样范围，已有批次可继续预检、准备与答题，保留题号、已保存答卷和判分，预检通过不得仍提示当前配置不符
- **AND** 宿主 MUST 仅按所选模型的统一配置指纹校验，不得另行匹配历史目录指纹、改写冻结记录或自动启动评测

#### Scenario: 所选模型或公共调用设置变化

- **WHEN** 评测模型路由、上下文、输出限制、推理、重试、供应商接口、协议或所选模型兼容设置发生影响调用的变化
- **THEN** 宿主 MUST 阻止不匹配的续答，计划预检提示可区分的差异类别，不泄露原始设置

### Requirement: Recover and display sampled round progress without duplicate allocation

宿主 SHALL 在同一事务中保存题目顺序、分配、批次受理与回执。上批冻结前 MUST 阻止后续分配。页面 SHALL 区分已分配题数与各策略在汇总和单批的已判分数。每个策略仅对其已发布 EX 为零或一的题计一次。

#### Scenario: Reject conflicting previews and replay the same request safely

- **WHEN** 两个客户端确认相同位置的预检，或客户端重放确认请求
- **THEN** 仅受理一次分配，重放得到原回执，冲突或过期提示重新预检

#### Scenario: Recover a reservation without starting a model

- **WHEN** 准备失败或宿主在计划发布前后退出
- **THEN** 未冻结时可按原分配重试，已发布时核验恢复为冻结状态，两者均不启动答题

#### Scenario: Restore allocations and reconcile a partial batch after interruption

- **WHEN** 某执行暂停、发生基础设施故障或在判分发布后尚未更新进度时退出
- **THEN** 同一题的独立执行按自己的发布记录恢复，待评分、基础设施失败和 Agent 复核不增加任何策略的已判分数

#### Scenario: Retry an unavailable grade checkpoint on demand

- **WHEN** 正式评分已落盘但记账前中断，重启时父目录暂不可读，随后恢复原目录
- **THEN** 后续读取评测范围进度或成绩时 SHALL 按需复核未成功核对的执行，补记缺少的 EX，目录、进度和报告一致
- **AND** 不要求再重启或答题，不改写已有预测和评分，不反复扫描已成功核对的历史执行

### Requirement: Native DSH model routes for evaluation

工作台 SHALL 从宿主 DSH 的模型目录提供可选择的模型。新登记使用 DSH 提供商和模型引用。策略执行 MUST 记录解析后的调用控制与答题镜像，并通过宿主 DSH 模型服务执行调用。答题容器 MUST 保持受限会话和只读候选库，模型凭据 MUST 留在宿主。宿主 SHALL 启动答题容器并处理 DSH 原生模型流。worker MUST 按题请求答题，在收到最终证据后持久化与评分。独立 CLI 提供题干导出、候选库发现、离线评分和逐题查询。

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
- **THEN** 工作台仅接受已配置的 DSH 模型引用，离线评分和查询可独立运行

### Requirement: 受限答题复用 DSH 运行控制

评测 SHALL 使用已绑定的 DSH 模型设置、重试和流式调用，不以固定请求次数或累计响应字节单独截断答题。保留容器隔离、单题运行时限、整包请求的缓冲保护和 SQLite 预算。答题镜像 SHALL 支持 DSH 原生重复工具提醒及自动上下文压缩。

#### Scenario: 多轮答题与原生上下文

- **WHEN** 代理在时限内继续第 25 次调用，收到原生重复提醒或需要压缩历史
- **THEN** 允许后续调用，包含摘要调用的实际用量。继续核验原会话、模型、固定指令、题目和策略工具，拒绝无关用户输入。压缩后仍以原题答题，提交仍须绑定已验证查询

#### Scenario: 中继诊断和大回放

- **WHEN** 整包请求过大或宿主拒绝中继请求
- **THEN** 保留可区分的安全诊断，不披露凭据和供应商原始错误
- **WHEN** 答题会话超过原有 16 MiB 导出阈值
- **THEN** 答题镜像只按事件交付原生会话，只有完整会话可供回放。缺失或中断的补充归档不丢弃已完成的答卷。历史未知故障码沿用通用故障展示

#### Scenario: 已有执行按当前策略环境续答

- **WHEN** 单批启动、继续或跨批安排已有执行，创建时的镜像标签已过期或同标签的镜像 ID 已变化
- **THEN** 在其他运行契约有效且已获启动授权时，按策略解析当前本地镜像并按实际 ID 派发未答题目。预检和续答均不得要求匹配历史镜像。保留原计划、已保存答卷、判分、复核和回放
- **AND** 当前环境不可用时停止新答题，仍可补评已保存的预测。清理遗留容器按原登记身份核验，无法确认时不得发起新答题

#### Scenario: 工作台省略镜像信息

- **WHEN** 查看预检、作业、历史阻塞原因、运行条件、对照和汇总
- **THEN** 不展示镜像信息，镜像差异不触发版本提示。历史旧版阻塞允许原地继续，当前环境不可用时提示检查答题环境

### Requirement: Review the native DSH answer history for an attempt

工作台 SHALL 将容器生成的 DSH 会话交给宿主 DSH 存储和归档，按答题尝试关联会话。工作台 SHALL 允许所有者打开原生 DSH「对话」和「轨迹」查看会话，评测查看入口不提供输入框。缺少可用会话时 SHALL 显示未记录。会话查看不改变预测、评分、补评分和答题隔离。

#### Scenario: Review the process behind a published answer

- **WHEN** 所有者在逐题结果打开已有 DSH 答题过程
- **THEN** DSH 原生对话和轨迹从该次会话读取可用的思考、消息、工具输入和结果
- **AND** 关闭查看后保留原评测和逐题状态，普通会话的选择不变

#### Scenario: Inspect a failed attempt and a later success

- **WHEN** 同一题记录了失败的答题尝试，随后由另一个 DSH 会话答题成功
- **THEN** 助手消息与工具结果归属各自原始尝试，补评分不生成会话记录

#### Scenario: Protect attempt history and keep original reports readable

- **WHEN** 会话记录缺失、交接的会话标识不匹配或请求未经所有者授权
- **THEN** 服务不返回该会话内容，已有合法批次的逐题结果仍可读取
- **AND** 可读取的会话只返回允许的消息及评测工具内容，日志路径、凭据和传输正文留在宿主

### Requirement: Refresh visible evaluation data independently

工作台 SHALL 独立刷新批次列表、所选范围的报告与当前展开的题目详情。工作台 SHALL 仅在评测内容可见时轮询。仍有相关工作在准备、排队、执行或请求暂停时，工作台 SHALL 更新进度并在工作结束后显示最终结果。已完成的报告及对应题目详情 SHALL 停止自动刷新。操作者仍可手动刷新列表、报告和已展开的详情。

#### Scenario: Open or switch a question without reloading its report

- **WHEN** 操作者在已选批次或汇总报告中展开、切换或收起题目
- **THEN** 展开或切换只立即读取当前题目的详情，收起不发起读取
- **AND** 过时的详情响应不会显示在新题目中或恢复已收起的详情

#### Scenario: Suspend report polling while settings are visible

- **WHEN** 操作者从评测结果、运行模型或 Agent 复核打开评测设置
- **THEN** 隐藏的评测视图停止轮询
- **AND** 返回评测时立即读取当前视图，包括仍展开的详情

#### Scenario: Follow the selected batch when polling the batch list

- **WHEN** 评测内容可见且操作者所选批次正在准备，或该批次有处于准备、排队、运行或请求暂停状态的策略执行
- **THEN** 批次列表在每次读取完成 2 秒后轮询。已冻结的父题单保持冻结状态
- **AND** 未选批次、执行暂停或结束且所选批次没有其他活动时使用 5 秒间隔，后台其他批次的状态不影响该间隔

#### Scenario: Stop after reading the final result

- **WHEN** 操作者打开已完成的汇总、单批、单次执行或复核报告，或所查看的任务刚刚结束，且该范围没有其他活动任务
- **THEN** 工作台取得最终结果后停止该报告和已展开详情的定时请求。仅切换窗口焦点或列表按期刷新不会重复读取这些内容
- **AND** 点击「刷新评测」仍可重新核验当前报告和已展开的详情，完成后保持停止

#### Scenario: Keep the active part of a comparison current

- **WHEN** 同一评测范围的策略 A 已完成，策略 B 仍在运行
- **THEN** 评测总览与 B 的活动进度继续更新，A 已展开的独立题目详情不跟随 B 重复请求
- **AND** 其他评测范围或批次中的无关活动不会重新启动已完成报告的轮询

#### Scenario: Resume only the affected reads

- **WHEN** 工作台确认当前范围有新策略启动、已有执行继续或新的复核作业开始
- **THEN** 恢复受影响数据的更新，同一查询上一轮自动读取未结束时不会发起重叠的定时请求
- **AND** 切换范围时旧响应不得覆盖当前内容。收到权限或来源失效结果时清除相应的受保护数据

#### Scenario: Observe a review that finishes between list reads

- **WHEN** 另一页面为当前汇总范围中的一个执行发起复核，且作业在两次列表读取之间结束
- **THEN** 批次列表按所属批次标记复核进度变化，复核记录按执行标明策略，不携带作业正文或逐题结果
- **AND** 受影响的报告刷新复核进度和结果，不触发模型

#### Scenario: Keep activity consistent when work starts during a list read

- **WHEN** 另一个客户端在批次列表读取期间启动执行，且该执行可能在下次列表读取前结束
- **THEN** 同一份列表中的执行活动标记和作业数反映同一时刻的状态，目录能显示最终结果
- **AND** 列表统计临时失败时保留上次数据并标明过时，后续读取可恢复

#### Scenario: Withdraw a failed source discovered by a directory refresh

- **WHEN** 另一批次活动导致目录刷新，目录发现当前已结束评测的某个执行不可用
- **THEN** 页面立即撤下该执行的旧成绩和证据，重新核验当前评测范围，保留其他可核实的执行
- **AND** 仅其他评测范围状态变化时不重读这份已完成报告

#### Scenario: Retry sampling after temporary model unavailability

- **WHEN** 运行模型页正在读取抽样进度，宿主暂时无法解析所选模型，随后恢复
- **THEN** 页面自动重试并恢复抽样进度和预检入口，不要求操作者重新选择模型

### Requirement: Read batch reports without blocking the host

工作台 SHALL 在 DSH 宿主主线程之外执行单批报告的整批文件检查、读取、解析和报告生成。单批报告 SHALL 保护所有者权限，核验来源并按现行口径返回批次与策略执行信息，不返回旧批次 origin 字段。报告服务临时故障 SHALL 返回安全的 503，来源真实不可用时 SHALL 返回 422 或在总览中隔离不可读的单侧。

#### Scenario: Respond to independent requests while a batch report is being read

- **WHEN** 已授权操作者发起单批报告读取，并通过独立连接读取资产列表
- **THEN** 资产列表可在报告读取期间正常返回

#### Scenario: Share one in-flight read for equivalent requests

- **WHEN** 同一实例收到同一批次且报告上下文相同的重叠请求
- **THEN** 请求共享一次整批读取并得到同一报告
- **AND** 一个页面断开时，其他请求仍可取得报告

#### Scenario: Read freshly published data after success or failure

- **WHEN** 上一次整批读取成功或失败后，操作者重新请求同一批次的报告
- **THEN** 工作台发起新的整批读取，并返回当前落盘状态或相应的安全错误

### Requirement: Compare two executions question by question

工作台 SHALL 在同一批次对照所选两种策略的执行，显示全题覆盖、可用判分的分子分母、评分口径、运行条件和按题配对结果。报告 SHALL 区分双方皆对、仅基准侧对、仅观察侧对、双方皆错，以及不可配对的原因。逐题支持核对两侧选库、SQL、诊断、耗时和 token，可用统计须说明样本数。

#### Scenario: Compare mixed outcomes

- **WHEN** 两侧结果覆盖四种同口径配对，另有基础设施故障、未完成或评分版本不一致的题
- **THEN** 每道计划题恰有一行，四格仅计双方均有同口径判分者，其余显示两侧状态和原因。可从行进入相应尝试
- **AND** 缺失用量显示未知，零分母显示不可用，不触发模型或复核

#### Scenario: Identify changes in the comparison conditions

- **WHEN** 两种策略的模型、调用限制、指令或逐题评分版本存在差异或未知
- **THEN** 报告展示差异。EX1 只配对双方可核验的相同评分版本。EX0 必须来自双方可核验的现行评分记录，未知版本、缺失原版值或损坏记录不得直接配对，也不得从 EX1 推断EX0

#### Scenario: Explain each judgment using the selected pairing basis

- **WHEN** A 的 EX1 为 1、EX0 为 0，B 的两种 EX 均为 1
- **THEN** 选原版后该题为仅 B 对，配对表及两侧展开详情均以EX0 标明 A 错、B 对。另列当前正式原因时明确标注所属口径
- **AND** 切回 EX1 后该题为双方都对。缺失所选判定时显示不可用，不用其他口径填补

#### Scenario: Count a verified original comparison even when current grading failed later

- **WHEN** 现行评分器已对两侧产生 EX0，A 为 0 且随后列映射失败使 EX1 为空，B 两种 EX 均为 1
- **THEN** 原版口径的两侧各有一道有效题，配对为仅 B 对。当前口径缺少有效判分，不计入可比题，正式覆盖不变

### Requirement: Preview and run text strategy B on a frozen batch or round

工作台 SHALL 在单批和跨批计划提供 B 执行预检，说明可按需查阅原生说明，仅 BIRD Dev 随题提供本题非空 evidence，展示当前库表列覆盖与诊断，以及拟运行条件，已选择 A 时可对照其条件。所有者 SHALL 可确认创建并显式启动。预检、准备及查看资料 MUST 不调用模型。

#### Scenario: Run only B on a sampled batch

- **WHEN** 在没有任何执行的抽样批次预检并确认 B，随后显式启动
- **THEN** 只创建 B，模型仅收到 B 契约，无 A 记录、调用或占位成绩
- **AND** 无有效说明时阻止 B 新答题，有效修订允许继续，绝不回退 A

#### Scenario: Add B after a completed A

- **WHEN** 所有者选择已完成 A 的批次，预检说明并确认 B，随后启动模型
- **THEN** B 使用同一题单、数据库映射和快照，此前的 A 仍可查看。批次显示两份独立结果和各自执行条件

#### Scenario: Inspect hint availability without disclosing the list

- **WHEN** 操作者在批次或汇总按题目提示分组或展开一题
- **THEN** 对照按冻结题目是否有非空 evidence 分组，空白归无提示，缺摘要单列。单侧可读时仍可分组，分母、净变化和用量沿用同题规则
- **AND** 摘要不携带提示全文。仅授权的 B 单题详情可核对经脱敏的本题提示或无提示状态，未答题不声称已传给模型

### Requirement: Explain document access and cost in a paired comparison

工作台 SHALL 对照全题覆盖、准确率和可比题表现，并对双方均答对的题提供同题成本比较。报告不采集或展示工具调用次数、调用题数、命中或送达统计。

#### Scenario: Compare cost at equal answer quality

- **WHEN** 两组的同口径结果包含双方均正确题与单侧正确题，部分 token 或耗时缺失
- **THEN** 总览保留全部分配题的两侧表现、退化与改善；双方均正确子集按指标仅用双侧均有记录的同一批题比较，并标注各指标的有效题数

### Requirement: Open a batch at its strategy overview

「查看结果」选中批次 SHALL 默认显示批次、题数、数据集、模型、评分口径和策略来源。A 基础工具、B 额外文本资料和 C 本地 Semantic 知识 SHALL 并列展示状态、已判分与计划题数、选库准确率、选对库后的 SQL 准确率、端到端准确率、可获得的用量。每项准确率 SHALL 可查分子分母，成本包含重试并逐项列有效题数。不得把缺失数据、无有效判分或未知来源解释为错误答案、零成本或零准确率。

#### Scenario: Open an empty or partially executed batch

- **WHEN** 只冻结题单、只运行 B、只运行 A，或执行处于准备、暂停、中断或故障状态
- **THEN** 各策略的状态清晰可辨，未运行的策略无冒用成绩，可查看已有结果与缺失说明，仍可按原规则单独准备尚未创建的策略
- **AND** 无执行不读取虚构的执行报告，不产生模型调用或判分
- **AND** 真实报告中分母为零的准确率展示实际分子、分母和无有效题提示，不显示零准确率。没有执行时保持无成绩

#### Scenario: Read a paired result without selecting an execution

- **WHEN** 同一批次的 A、B 各有一份可核实的执行，无论谁先运行或各自判分多少
- **THEN** 默认按 B 相对 A 展示双方各自有效题与同口径可比题的分子分母、仅 B 对、仅 A 对、双方对、双方错、不可比及其原因，净变化以可比题为分母，零可比时无变化率
- **AND** 可核对条件差异和双方均正确的同题成本，切换 EX1 与 EX0 时按对应口径重算同题统计

#### Scenario: Isolate unreadable executions

- **WHEN** 一侧的执行计划或逐题记录无法读取，包括已完成执行缺失正式 EX
- **THEN** 单侧读取故障有提示且不遮蔽另一侧，已占用但关联失效的策略不显示为未创建，刷新可恢复，不同冻结来源不可配对，运行或暂停中的部分成绩仍可查看

#### Scenario: Verify the frozen parent on every report read

- **WHEN** 固定或抽样批次已发布执行和成绩，磁盘上的冻结题单丢失、被替换、变为链接或不再匹配控制库冻结摘要
- **THEN** 批次总览、单执行报告、题目详情和复核均拒绝返回成绩，说明冻结题单无法核验。评测总览排除该批，成绩和对照不计入该批的任何一侧。直接按作业查询的复核及其成绩摘要也不得绕过检查。不得受理新的复核
- **AND** 结果目录按受影响的来源标记不可用，缓存完成时间不能跳过核验。无关批次和其他抽样范围可读。恢复原题单后，同一读取器刷新即恢复，不需要原始数据集、在线模型、重新评分或重启

### Requirement: Drill down from a batch to its answer evidence

总览 SHALL 支持进入单策略逐题记录、全部配对、四种配对结果与不可比原因，逐题核对两侧 SQL、判定、用量、实际说明、尝试与原生会话。控制和复核 SHALL 标明实际执行。浏览 MUST 只使用经过所有者授权的受检报告和所选题目详情，不请求模型、不写历史文件、不在宿主主线程逐题扫描整个批次。

#### Scenario: Navigate without losing the selected scope

- **WHEN** 从单侧或差异分类进入一题，切换策略、口径、关闭回放、返回上层或等待刷新
- **THEN** 保留批次和仍适用的筛选与题目选择，详情和会话与所示执行一致。前一批次、前一执行和已收起题目的响应不覆盖当前选择
- **AND** 切换批次后重置旧筛选，运行、暂停、继续和复核只作用于明确显示的执行，窄屏可核对两侧
- **AND** 在仅 B 对的分类中展开一题，返回总览后进入全部，该题仍展开。切换到不含此题的分类时收起

#### Scenario: Read only the evidence in view

- **WHEN** 页面打开批次、切换配对分类、展开或切换题目
- **THEN** 批次总览复用已投影的逐题摘要，分类切换不批量取详情，展开仅取对应题号的单侧或双侧详情
- **AND** 同上下文的重叠整批读取共享工作，权限失效清空受保护报告、证据和回放

#### Scenario: Preserve the last authorized report only during a transient service failure

- **WHEN** 报告 worker 启动、通信或运行临时失败，随后恢复
- **THEN** 宿主返回不披露内部错误的 503，页面标记上次数据已过时并保留同一范围的筛选和展开，刷新恢复。真实来源缺失或校验失败时拒绝继续展示该来源成绩
- **AND** 401 或 403 清空受保护的报告、详情、回放与操作。重新获得授权后只按当前范围重新读取

### Requirement: Show strategy results across round batches

「查看结果」与「Agent 复核」SHALL 共用批次范围选择，默认全部批次。「查看结果」SHALL 按所选范围汇总，显示题集、模型、来源、评分口径、范围、分配和可核验冻结题数，直接并列显示 A 基础工具、B 额外文本资料和 C 本地 Semantic 知识的状态、正式覆盖、三项准确率、用量。每个策略的完整成绩 MUST 由同一范围预定题集每题恰一个该策略的正式 EX 组成。未运行、未分配、待答题、待评分、基础设施故障、不可读取和无有效分母必须可辨。不得合并不同策略填空。

各方法的成绩 SHALL 以所选判定和批次报告规则逐题累计分子分母，零分母明示不可用。用量逐项列含重试的可用题数与合计，缺失不计零。复核 SHALL 按同模型配置和规则取每个执行每道题最近受理且有结论的一次。读报告 MUST 沿用所有者保护，不启动模型、不判分或改写成绩。

#### Scenario: Publish the same scores as one batch and as multiple batches

- **WHEN** 两份评测以相同的正式逐题判分覆盖相同题集，其中一份拆成不同大小的多个批次
- **THEN** 两份评测三项准确率的分子和分母分别相同，尾批与其他批次中的每题权重相同

#### Scenario: Switch between aggregate and batch reports

- **WHEN** 操作者在查看结果或 Agent 复核中从全部批次切换到一批，再返回
- **THEN** 查看结果可从汇总成绩进入批次总览或相应策略、同题差异，Agent 复核显示范围内的执行、记录及发起入口，返回时恢复适用的抽样范围和来源
- **AND** 逐题详情及回放定位至实际批次、执行及题目
- **AND** 切换视图不会自动提交复核请求

#### Scenario: Keep sources separate when strategies cover different batches

- **WHEN** 两批分别只测 A 和 B，且均已复核
- **THEN** 各策略只有自身一批的成绩，均无完整覆盖，可比为零，复核不混用
- **AND** 在另一批补齐 B 后只有 B 可能完整，A 的成绩保持原样

#### Scenario: 只用批次选择器切换范围

- **WHEN** 同一输入分配了三批，另有独立固定批次或其他模型的数据
- **THEN** 新打开页面默认汇总最近分配的抽样范围，批次选择器可直接切换全部批次或单批。不同输入独立标识，固定批次不混入汇总。没有抽样时可默认查看全量固定批次
- **AND** Agent 复核只列所选范围的策略，成绩完成或故障不触发跨范围跳转。页面不提供轮次选择或新建轮次。重新打开页面时按当前输入重新选择默认范围

#### Scenario: Browse assigned batches before the first execution

- **WHEN** 当前范围已有冻结题单，尚无任何策略执行
- **THEN** 目录与总览显示来源、已分配数、总题数和已冻结的有序题号，明示未运行、无成绩
- **AND** 不产生任何策略执行、预测、判分、复核或答题调用

#### Scenario: Check availability on each catalog refresh

- **WHEN** 上次已查过完成时间，刷新时完整抽样范围的执行计划暂时不可读
- **THEN** 目录标识受影响来源，保留当前范围并提示故障，恢复后可读
- **AND** 缓存完成时间不能绕过计划核验，轮询无需重新扫描所有历史逐题文件
- **AND** 全量固定批次已确认归属而执行计划无法读取时，首次查目录与缓存预热后均标明该来源不可用

#### Scenario: Browse independently recorded and unavailable results

- **WHEN** 有可核实全题集覆盖的独立固定批次和部分覆盖的固定批次
- **THEN** 全量固定批次以自身为独立范围，本批各策略同属一项，不与抽样范围或其他固定批次合并。部分批次只在批次入口浏览，故障有明确反馈。Agent 复核沿用已选范围，仅允许对可核实的已有答卷启动复核

#### Scenario: Detect an unavailable score in an earlier batch

- **WHEN** 一个早期批次的已发布评分暂时不可读
- **THEN** 单执行报告不可用。评测总览标明故障并排除该批该侧成绩，保留其他受检结果。父题单不可核实时排除该批双方，不能继续标为完整，原位恢复后刷新可读
- **AND** 总览已发现唯一完整策略缺分时，批次选择器不能继续以缓存完成时间标记完整。另有完整可读策略时保留其完成状态

#### Scenario: Apply the same source check to all reports

- **WHEN** 某批受理记录与抽样范围身份、分配题号、模型、快照或冻结题单不符，或批次计划数与实际分配数不符
- **THEN** 目录标记相关来源不可用，跨批复核拒绝该来源。总览按实际分配计算范围，仅排除该批成绩，不挤占后续批次的位置
- **AND** 已占用策略的执行关联无法核实时，标为不可核实，不作为未创建策略推荐补测，不通过失效关联读取详情或控制。原位恢复后刷新可读

#### Scenario: Aggregate reviews without filling missing coverage

- **WHEN** 同一范围的部分批次已有复核，其中一批重复复核
- **THEN** 按判定方法列出覆盖和逐题结果，同题重复复核不重复计数
- **AND** 选择批次可查看该批各次复核记录，Agent 复核保留当前判定和原预测

### Requirement: Browse managed batches in the configured evaluation store

「语义工作台 → 评测」 SHALL 仅从当前管理目录读取冻结批次和所属执行，以稳定的批次 ID 和执行 ID 定位。列表和详情 MUST 受 DSH 所有者认证保护。浏览器不得提供报告路径。读取不改变批次或发起答题、评分和复核。

#### Scenario: Refuse incompatible evaluation storage without migration

- **WHEN** 登记包含外部旧批次、存有批次记录却没有控制库，或控制库使用旧策略定义（包括原 A/B/C 与 A/B/C/D）、含多余的 graded 列、缺少策略非空约束或父批次外键，或存在无绑定执行
- **THEN** 宿主明确拒绝启用，不升级、清空、改写旧记录或启动作业。现用登记可省略 `legacyBatches` 或保留空数组。

#### Scenario: Check required control and sampling structures before any write

- **WHEN** 已有运行盘缺少控制或抽样必需表、字段（包括 `execution_links.plan_digest`）、主键或单写者唯一约束、外键数据不一致，或定义与现行结构不符
- **THEN** 在更改日志模式、建表、开启消费或恢复作业之前以只读方式拒绝，返回不支持该运行盘的诊断，控制库字节与目录清单保持原样
- **AND** 合法空目录或空白数据库可初始化，现行 A/B/C 控制库可以重开并保留设置、题目分配、批次、执行及判分，不依赖逐题结果文件可用或联网

#### Scenario: Refuse requests outside the operator boundary

- **WHEN** 未认证浏览器或非所有者身份访问评测接口，或所有者请求未登记的 ID、直接路径、路径穿越或已换成链接的批次记录
- **THEN** 宿主拒绝请求，且不披露路径、参考答案、轨迹、凭据或未授权批次的存在

#### Scenario: Handle absence and incompatible records

- **WHEN** 实例尚未配置评测、尚未生成批次，或某个管理批次缺失、尚未发布或格式无法读取
- **THEN** 页面区分该状态并给出可理解的反馈，其他可用批次仍可浏览
- **AND** 已移动的批次不会被自动迁移或重绑发现 ID

### Requirement: Manage one execution per strategy within the selected batch

工作台 SHALL 在固定与抽样批次提供一致的策略选择。A、B、C 都须显式选择。单批统一预检并确认创建，准备后单独启动，已选评测范围也可在单独预检后显式确认计划，授权宿主逐项准备并启动。每个批次每个策略在当前结果中最多保留一份成功发布的执行。只有所有者完成对应结果初始化后，才可替换曾经成功发布的执行。新执行 MUST 复用冻结输入，不分配新题。控制、报告、复核、详情与回放 SHALL 校验所属关系和权限。

#### Scenario: Add an execution to a fixed or sampled batch

- **WHEN** 在单批入口对零执行批次选择 A、B 或 C，核对预检的运行条件和适用资料，确认创建，随后显式启动
- **THEN** 只有所选策略产生执行和答题请求，重放准备请求返回同一回执，重复新建同策略不会产生第二份执行
- **AND** 可再选择其他策略，暂停、失败重试、补评分和 Agent 复核沿用各自执行

#### Scenario: Replay only an identical preparation request

- **WHEN** 同一请求 ID 在当前宿主或重启后再次准备执行，且对应执行未经初始化
- **THEN** A、B、C 都按动作、批次、明确策略和预检 ID 核对回执。全部一致才返回原作业
- **AND** 更换策略或预检 ID、沿用未绑定策略的旧请求 ID 均返回冲突，不新增执行，不影响原批次和执行回查

#### Scenario: Keep controls and evidence associated with the active selection

- **WHEN** 两次执行包含相同题号和尝试序号，操作者切换运行状态、详情、回放或 Agent 复核
- **THEN** 所示内容、控制动作和复核来源都匹配所选执行，旧响应不得覆盖当前选择
- **AND** 跨批次错配标识、直接路径及非所有者请求被拒绝

#### Scenario: Keep an unacknowledged command bound to its original target

- **WHEN** 启动、暂停、继续或复核提交后回执不确定，随后切换到另一执行、批次、页面或重新载入
- **THEN** 显示未决动作和原批次、策略及执行标识，只有在原操作页面重新核实原目标后才可由操作者显式重试。重试复用原请求 ID、动作、目标与原参数，绝不自动重放或改绑
- **AND** 无执行的生成与准备命令标明预检或批次和拟建策略。授权失效时隐藏受保护内容和重试入口，恢复授权后仍须匹配原目标

#### Scenario: Recover an execution whose source is temporarily unavailable

- **WHEN** 执行目录已发布且准备作业尚未结算，宿主重启时所属批次暂时不可读取
- **THEN** 宿主 MUST 保留执行 ID 和策略占用，标明受阻并拒绝重复创建，恢复原目录后同一执行可显式继续，重启本身不发起答题
- **AND** 若能确认中断发生在执行目录发布前，该策略仍可重新准备

#### Scenario: 仅在显式初始化后重新创建同策略

- **WHEN** 原成功执行已按所有者确认的范围初始化，在同一冻结批次重新预检并确认相同策略
- **THEN** 按当前模型、镜像及资料要求核验，使用全新的执行标识和空进度。单批仍须另行启动，跨批执行仍须明确确认计划。同一策略再次创建仍受唯一性限制
- **AND** 初始化取消、失败回滚、仅清空知识、暂时无法读取结果或普通重启均不解除已有成功执行的占用

### Requirement: Compare matched questions across frozen batches of one round

工作台 SHALL 仅在同一抽样范围的同一冻结题单内按题号匹配所选两侧，再跨批汇总。不得跨评测范围、题集版本、抽样模型配置或数据库快照拼接成绩。比较 SHALL 沿用所选方向，默认 B 相对 A，分别列出各自有效题和双方可比题的正确率、覆盖、四种结果及不可比原因，明确条件差异、混合或未知版本。净变化为仅观察侧对数减仅基准侧对数后除以可比题数，以百分点展示，零可比时不可用。

#### Scenario: Reverse the apparent direction under unequal coverage

- **WHEN** A 各自答对 5/8、B 答对 2/4，在四道可比题中 A 答对 1 道、B 答对 2 道
- **THEN** 同时看到各自正确率、可比题正确率和 B 相对 A 净增 25 个百分点，剩余四题可按原因定位
- **AND** 双方均正确的题按输入、输出、工具和耗时分别取两侧都有完整记录的题，标明实际样本数

#### Scenario: Change the comparison basis

- **WHEN** 在 EX1 和 EX0 之间切换，存在不同评分版本、缺失原版值或原版已完成但 EX1 为空的题
- **THEN** 当前只比可核实的同版本判定。原版仅要求两侧有可核实的原版判定。各自有效、配对、分类、成本和逐题展示随口径更新，正式覆盖与成绩保持原样
- **AND** 已发布的评分版本未知时，即使 EX1 为空也显示版本未知及不可比原因，不将待评分题当作未知版本

#### Scenario: Inspect coverage gaps without filling in answers

- **WHEN** 仍有未分配题、未冻结批次、未测策略、执行中断、暂停或不可读
- **THEN** 总题数、可比数、四种结果和各类缺口可核对，缺口不计错题或零费用，未分配不捏造题号，可定位缺失策略对应的批次

### Requirement: Navigate from round results to authorized evidence

评测总览 SHALL 显示各批次的覆盖、成绩与缺少的策略。操作者 SHALL 能按策略、差异或不可比原因进入相应批次与题目，核对两侧判定、SQL、用量、说明、尝试与 DSH 会话。仅使用当前明确目标进行控制与重试。

#### Scenario: Return to a filtered round

- **WHEN** 从指定评测范围、策略或分类下钻，关闭回放、返回或刷新
- **THEN** 保留仍适用的评测范围、策略、筛选和比较口径。切换范围后旧名单、进度、详情和回放不得覆盖当前选择，窄屏也可查看
- **AND** 批内修改判定方法后返回，恢复进入批次前的汇总口径、分类和仍匹配的展开题目。
- **AND** 缺少策略时可定位到该批，也可进入当前评测范围的策略计划。浏览、定位和预检不触发批量执行。只有明确确认计划才授权其中列明的操作，单批控制和 Agent 复核仍须独立确认

#### Scenario: Read round summaries once and protect evidence

- **WHEN** 打开总览、切换分类和口径或展开一题
- **THEN** 汇总报告的文件扫描与投影在宿主主线程外进行，相同上下文的重叠读取共享工作，不为比较重复扫描同一执行。分类和口径使用已读摘要，展开只取目标题详情
- **AND** 临时服务故障标明同范围上次数据过时。来源失效移除受影响成绩。401 或 403 清除受保护的报告、详情、回放及操作，授权恢复后重新读取

### Requirement: Analyze matched results by group

汇总与批次 SHALL 在同题差异中按目标库、难度、题目有无 evidence、指定策略在所选方法下的判定原因分组。每个维度 MUST 覆盖所选范围一次。只在同一冻结批次按题号配对后累计，组内明示口径、方向、可比与总数、改善、退化、不可比、双方可比正确数及净变化。净变化以可比数为分母。用量 SHALL 逐项仅取同口径双方都对且两侧完整的样本，显示有效数、合计和观察侧减基准侧的差值。

#### Scenario: Compare unequal batches and coverage

- **WHEN** 同一题集按 3、4、1 题分批，A 正式正确 5/8，B 为 2/4，四道可比题中当前 A 对 1 题、B 对 2 题，原版 A 对 0 题、B 对 2 题
- **THEN** 各维度组内四格、缺口和有效用量可合回总计。EX1 净增 25 个百分点，切换原版后净增 50 个百分点，正式成绩不变
- **AND** 单批使用同样算法，真实零值计入，少一侧记录的指标剔除该题，零样本不展示零成本或差值

#### Scenario: Retain gaps without inventing scores or metadata

- **WHEN** 某组缺一侧、零可比、来源损坏、未知版本、尚未分配或没有可读题目摘要
- **THEN** 保留可核实侧及不可比原因，零可比无净变化率。缺少分组依据的范围单列，不推断题号、目标或判定。损坏父题单排除双方，损坏执行仅排除该侧
- **AND** 已发布状态与 EX1 矛盾的执行不能进入组内成绩、比较或详情。允许已产生原版判定后当前列映射失败的合法记录

#### Scenario: Relate changes to observed diagnostics

- **WHEN** 查看任一侧的失败原因，且存在重试、未尝试和未创建执行
- **THEN** 分组标明策略和判定方法，原始诊断保留。
- **AND** 已保存预测的答题尝试号断档或类型不符时，不能把剩余记录当完整成本。
- **AND** 提示分组仅描述观察结果，不把整体策略差异单独归因于提示或说明。改变判定方法不改写诊断证据

### Requirement: Navigate from grouped comparisons to authorized evidence

工作台 SHALL 复用同一批受检摘要，在组内按配对结果或不可比原因下钻。按批次、策略执行和题号加载当前展开的可用证据。浏览 MUST 不新增模型调用、判分、控制或批量详情读取。

#### Scenario: Inspect and return to a selected group

- **WHEN** 在汇总选组、选退化或改善、展开一题、进入本批改变口径后返回
- **THEN** 原评测范围、分组、分类、口径和仍匹配的题目恢复，窄屏可读。单侧题只读取可核实的一侧。可返回分组或切回未分组总览

#### Scenario: Refresh or lose authorization during analysis

- **WHEN** 重新读取后组成员变化、切换批次、读取暂时失败、报告来源损坏或权限失效
- **THEN** 按当前授权和范围重算，失效成员不再展示旧详情或回放，旧响应不覆盖当前选择。临时故障保留并标记同范围上次数据，401 或 403 清空受保护内容
- **AND** 展开题的任一侧详情临时失败时，只标记该侧上次证据过时。单批唯一可读执行失效后保留分组返回入口，清除旧展开，刷新恢复不能自动重新取证
- **AND** 批次列表已确认父题单不可用时，不展示旧批次成绩或证据。经评测设置进入运行页沿用同一切屏规则，不把旧题展开到其他执行

### Requirement: Drive selection and reporting from built-in strategies

工作台 SHALL 以同一组内置策略确定可选项、顺序、预检要求、执行身份、正式进度、统计与下钻。比较方向 MUST 由明确的策略对确定。仅内置 A、B、C，按声明顺序以较早一侧为基准。未知策略和不符合策略要求的预检 MUST 拒绝。

#### Scenario: Add C to a current store with existing results

- **WHEN** 在现行控制库有 A 或 B 成绩的批次准备 C
- **THEN** 原题单、快照、原执行及判分保持，C 可独立启动、统计、定向对照和复核，同策略不可重复创建

#### Scenario: Check the selected execution before creation

- **WHEN** 请求单批执行预检、确认创建或准备已受理的执行
- **THEN** 三种策略共用执行预检入口。必须明确指定内置策略，核对预检与确认、准备的批次、策略、模型和镜像。拒绝路径、资料版本、缺失或未知策略，不发布不匹配的执行或请求答题

### Requirement: Keep refreshed reports consistent with verified evidence

工作台 SHALL 区分主动刷新的新观测与此前的在途读取。同一观测下等价的重叠读取 MUST 继续共享。已确认失效的来源 SHALL 立即退出总览、分组、统计、证据、回放和相关操作。更早的读取不得重新启用该来源。

#### Scenario: Refresh while a previous observation is pending

- **WHEN** 旧总览仍在读取，已展开题的执行记录失效，操作者再次主动刷新
- **THEN** 新刷新可获得新的受检观测。详情确认执行不可用时排除该执行，迟到的旧总览不会复活其成绩。恢复原记录后新的核验可使其重新可用
- **AND** 等价并发报告仍共享读取，一个客户端取消不破坏其他客户端

#### Scenario: Revoke a parent while the round and evidence are stale

- **WHEN** 汇总及详情读取临时失败，批次列表已证实其中的父题单不可用
- **THEN** 移除该批双方的成绩、题号、详情、回放和操作，保留实际分配缺口和其他可核实批次。仅恢复列表不会恢复旧证据
- **AND** 单纯临时故障继续保留并标记同范围上次结果，401 或 403 清除受保护内容

#### Scenario: Return from another view after a source fails verification

- **WHEN** 汇总、单批、执行报告或题目已确认某执行失效，先前读取的目录或其他范围报告仍在途中
- **THEN** 返回原范围必须重新核验，迟到的目录不得回填已失效的完成时间。未取得新的有效报告前不提供该执行的继续或复核操作，其他来源和未冻结批次的准备恢复不受影响

### Requirement: Verify the entire execution before serving one question

单题查询 MUST 遵从总览的执行级来源和判分完整性核验。整批检查 SHALL 在报告 worker 中完成，详情只投影和返回请求的那一题。不得依赖先前是否打开过总览。

#### Scenario: Refuse an adjacent question on a damaged execution

- **WHEN** 两侧均有成绩，一侧某题正式状态与 EX1 矛盾或丢失应有记录
- **THEN** 该执行的本题和相邻题都不能取得详情，另一策略可读，恢复后同一读取器可重新取得目标题。合法的 EX1 为空而原版有效的记录仍可读
- **AND** 准备中或准备失败的执行即使已有磁盘记录也不提供报告、对照或证据

### Requirement: Keep group coverage available without readable summaries

进入汇总或冻结批次 SHALL 可直接选择分组，即使没有执行或没有可读摘要。相关预检失败信息不得误指另一策略。

#### Scenario: Enter an empty or wholly unreadable scope

- **WHEN** 首次查看零执行、部分未分配或没有可读摘要的范围
- **THEN** 保留未运行或来源故障提示和可核实的冻结题号。按实际范围列出缺口，不虚构题目、分数、判分分母、净变化或成本。选择分组不发起额外请求或操作
- **AND** 抽样批次的分配凭据失效时，零执行总览也不得提供冻结题号或策略创建入口。准备中的批次按未冻结列示

### Requirement: Lead overviews with the matched conclusion

汇总和单批总览 SHALL 在独立成绩前标明所选范围、对照方向、判定方法、可比题数与总数、双方可比正确率及分子分母、改善、退化、净改善题数与百分点。原始答题进度始终使用 EX1，各策略展示的正确率使用所选判定方法。无可比题不得给出虚构的变化或成本。

#### Scenario: Explain gains under unequal coverage

- **WHEN** 八题按 3、4、1 冻结，A 正式正确 5/8，B 正式正确 2/4，当前可比 A 为 1/4、B 为 2/4，原版 A 为 0/4、B 为 2/4
- **THEN** 当前结论为 B 相对 A 净增 1 题和 25 个百分点，切换原版后净增 2 题和 50 个百分点，正式成绩不变。切换及分组不额外请求报告或详情

#### Scenario: Inspect a gap or return from evidence

- **WHEN** 只读到单侧或尚未运行，或从分组进入批次后返回
- **THEN** 显示可核实的成绩、缺口与适用入口。桌面和窄屏均可查看结论，保留适用的来源、筛选、口径、分组及展开目标

### Requirement: Explain average and incremental usage

工作台 SHALL 按策略逐项给出输入、输出 token和耗时的含重试合计、每题平均和有效样本量。每净新增一道正确题的额外 token SHALL 使用全部可比题两侧输入与输出的合计差除以净改善题数，方向与对照一致。双方均正确的成本仍逐项取双侧完整样本。

#### Scenario: Include all matched outcomes and exclude gaps

- **WHEN** 可比题含单侧正确和双方都错，另有未配对题，全部可比题两侧输入、输出完整且净改善为正
- **THEN** 仅可比题进入总 token 差，包含其重试，负值表示节约，真实零值照常计入。改变口径或选组后重新计算

#### Scenario: Withhold an undefined incremental cost

- **WHEN** 缺少任一可比题的任一侧输入或输出、无可比题、净改善为零或为负
- **THEN** 不显示额外 token 数值，说明不适用或缺失原因。某项无有效样本时不展示零均值

### Requirement: Identify sources consistently across screens

运行、结果、批次及复核 SHALL 对同一对象使用一致的短标识和可核对的题数、已有时间。复核作业和策略执行来源必须可区分，选择与操作依旧按完整标识绑定。

#### Scenario: Trace a batch through execution and reviews

- **WHEN** 从运行页面核对某一范围的批次及策略，再看结果与复核
- **THEN** 同一批次短号一致，时间说明实际含义。全量固定批次用父批次标识，复核标明实际策略和可用的执行来源

#### Scenario: Return from model controls without choosing another target

- **WHEN** 操作者在汇总页使用EX0、目标库分组和仅 B 对分类展开一题，切到运行页再直接返回
- **THEN** 无论运行页没有批次还是记着别的批次，仍回到原范围、分组、口径和分类，只在重新核实题目归属后展开。浏览不发起控制请求
- **AND** 明确选择批次或执行、创建或进入计划后以新选择为准。已撤销的来源和失效授权不能恢复旧证据或回放

### Requirement: Preview explicit strategies on frozen round batches

所有者 SHALL 可在所选抽样范围或全量固定范围，预检一个或多个内置策略。预检 MUST 不分配题目、不新建批次、执行或调用答题模型。页面 SHALL 标明评测范围、模型、策略、批次、已有成绩、待答和待评分数、跳过与阻塞原因，以及适用的 B 原生说明库表列覆盖和本题提示规则或 C 的各类已发布文档数。预检不得接收路径、凭据或替代模型。

#### Scenario: Fill only the remaining five B batches

- **WHEN** 1,534 题按七批 200 和尾批 134 冻结，A 全部完成，B 完成前三批 600，所有者只选 B
- **THEN** 计划仅含后五批 B，预计新增答题 934 道。确认前答题请求为零，已完成 A、B 及题目归属保持不变

#### Scenario: Distinguish actionable work from coverage gaps

- **WHEN** 存在未分配、未冻结、未创建、准备中、已准备、排队、运行、暂停、中断、待评分、失败、已完成或来源损坏
- **THEN** 仅对已冻结可核实的目标提供创建、启动或显式继续，区分已有预测与待答题。已完成或运行中的作业跳过，来源损坏或不可重试的作业受阻，无可执行项时不能确认
- **AND** 可以只选 C 首跑或同时选多个策略。一个策略受阻不会改为另一个策略

### Requirement: Admit one durable round plan within its confirmed scope

宿主 MUST 绑定有时效的预检、评测范围、策略、批次、执行修订、已保存工作和运行契约。所有者显式确认后，按冻结分配和内置策略顺序在现有单写者队列受理。准备失败、可重试失败、暂停和中断必须额外明确选择才可继续。已保存预测只能补评分，已完成题不能再次答题。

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

- **WHEN** 在计划中切换评测范围、授权失效、服务暂时故障或已知来源失效
- **THEN** 过期响应不能控制其他评测范围，未授权时清除受保护内容，来源失效不得沿旧摘要确认。进度不另行轮询每批或批量读取题目证据

#### Scenario: Replay a confirmed plan while the consumer is offline

- **WHEN** 计划已经事务受理，消费 worker 退出但宿主仍持有可读的控制库
- **THEN** 相同请求返回原计划回执，异参复用拒绝，未受理请求报告后台不可用。回查不重启 worker、不重放模型作业

#### Scenario: Refresh progress without projecting the private job payload on the host

- **WHEN** 同一范围存在带逐题检查点的大量历史作业，多个页面同时查进度或所有者暂停当前计划
- **THEN** 同一观测共享报告读取，宿主轮询不逐次加载并解析历史作业正文。进度只投影计划身份、数量及当前状态，暂停仍在单个写事务内核实活动作业
- **AND** 固定批计划的首次实际派发须核实完整模型绑定，每轮工具交互单独准备调用，配置漂移时中止。仅补评分不准备模型调用

#### Scenario: Retain the model check for alternate adapters

- **WHEN** 固定批计划使用原生 DSH 模型或未承诺在派发时核验配置的适配器
- **THEN** 原生首个调用只准备一次，后续工具轮各自核验。其他适配器继续在 worker 侧检查。抽样范围保留专门的配置漂移诊断

### Requirement: Select a matched comparison in the workbench

单批和汇总 SHALL 默认 B 相对 A，仅可切换 C 相对 A、C 相对 B。比较反映策略整体差异，MUST NOT 分别归因于说明或提示。所选方向 MUST 统一约束统计、成本、分组、缺口、分类、详情与回放。宿主 SHALL 对每个执行核验所属冻结批次。页面只从同一批次的受检摘要按内置方向配对，不能选择同侧、反向或跨来源组合。

#### Scenario: Change the two sides

- **WHEN** 选择另一对策略
- **THEN** 沿用已核实摘要和当前评分口径，重置分组、分类和展开项。缺侧时只报缺口，不借用第三侧，切换不触发模型或复核
- **AND** 可按 B、C 各自的失败原因分组，展开只读取所选双方的对应题目，各策略成绩使用所选判定方法

#### Scenario: Return from another comparison

- **WHEN** 从汇总对照进入批次，修改批次对照，再返回汇总
- **THEN** 进入时沿用汇总方向，返回时恢复原方向、口径、分组、分类和仍匹配的展开题目，旧请求不得覆盖当前选择

#### Scenario: 查询可核验的成绩与复核

- **WHEN** 所有者从结果目录查看单批或汇总成绩、切换评分口径或查看复核
- **THEN** 页面使用 `overview` 与 `round-overview` 的逐题摘要计算成绩和对照，保留 `results`、`executions`、`report`、`question` 及 `reviews`、`review` 查询，拒绝原 regrade 和 result-regrade 接口
- **AND** 已移除的 `view=result` 和 `view=compare` 返回 400。失效的执行不能参与对照，其他可核验侧仍可查看

### Requirement: Schedule and compare Semantic strategy C

独立评测工作台 SHALL 提供单批和跨批 C 预检、确认、暂停、继续、复核和与 A、B 的同题对照。模型和策略 MUST 与执行一致，答题使用当前 C 镜像，沿用单策略唯一性、显式确认、回执与题间恢复边界。

#### Scenario: Preview and confirm C

- **WHEN** 所有者从冻结批次或汇总选择 C
- **THEN** 展示本实例已发布知识的各类数量、可见范围和阻塞原因。不得接受用户提交的目录或与 B 互换执行预检，预检不会调用模型。单批确认时再次核实原批次的候选库快照，快照缺失或不一致时不得受理

#### Scenario: Compare Semantic results

- **WHEN** 查看 C 汇总、同题对照、分组或逐题尝试
- **THEN** 独立显示 C 的成绩、成本和同题配对结果。

#### Scenario: 原始数据基线和追加 C

- **WHEN** 本环境知识为空或知识根缺失、错绑、不可核实
- **THEN** A、B 仍能在该数据集的全部候选库上按各自资料契约运行，不读取知识。单批及跨批计划新增 C 均受阻，MUST NOT 回退至其他目录
- **AND** 本环境发布知识后可以向同一冻结批次追加 C，新答题查询当时已发布的知识，补评分、复核与同题比较不依赖当前知识

### Requirement: 在 KaggleDBQA 实例完成工作台评测

独立工作台 SHALL 显示当前数据集身份与真实评测数量，复用固定批次、分批不重复抽样、策略调度、暂停恢复、复核和报告。BIRD Dev 保持既有三策略口径。

#### Scenario: 固定批次及跨批汇总

- **WHEN** 所有者在 KaggleDBQA 实例选择模型并预检或创建批次
- **THEN** 设置显示 272 题和 8 库，抽样范围包含所有题，批次按同一题单和快照安排 A/B/C，重启恢复不重复分配
- **AND** 正式工作台和其他数据集不能混用该实例的运行与资料

#### Scenario: 同题分析

- **WHEN** 在单批或汇总查看策略结果
- **THEN** 可分别配对 C 与 B、C 与 A，核对原始划分、来源和逐题改善退化，明确项目评分与官方设置差异

### Requirement: 在评测数据源配置维护问答

评测实例 SHALL 允许所有者在数据源页面随数据库授权一并保存 0 到 100 的整数百分比，默认 70%。正式工作台不显示该设置。

#### Scenario: 预览和保存

- **WHEN** 所有者选择单库、全部库或不授权，查看初始比例
- **THEN** 保存前可查看所选各库及合计的维护与留出题数。说明模型可见的数据库、业务文档和维护题干、参考 SQL、已有提示，说明历史暴露和改库后新开会话。页面不返回题干或答案
- **AND** 空白环境可先保存比例。保存和重新扫描不调用模型、不改变答题候选集，不调整抽样、批次或报告

#### Scenario: 比例固定后管理授权

- **WHEN** 已开放维护问答或已建立批次
- **THEN** 显示固定比例并禁止编辑，仍能选择、切换、收窄和撤销数据库授权。非法比例、冲突或资料失效时明确说明原因和恢复方式，不将失败显示为成功

### Requirement: 单批与计划校验新增 C 的维护范围

宿主 SHALL 在单批及跨批计划有 C 新答题的预检、确认及答题前核验受管题集与知识资料，沿用现有所有者权限、受理、重试和恢复规则。浏览器不得提供划分、比例或资料路径。

#### Scenario: 授权变化后确认

- **WHEN** 单批或跨批预检通过，确认之前数据库授权或累计开放发生变化
- **THEN** 按当前累计开放记录检查抄录。有效知识修订或授权记录变化不使预检失效。抄录或题集错配阻止受理
- **AND** 作业不保存资料版本。题间新增抄录、未结算变更或失效来源时，停止该执行的新答题并说明原因

#### Scenario: 说明自动提供的领域卡摘要

- **WHEN** 所有者在单批或跨批计划中预检 C 的知识覆盖
- **THEN** 显示知识数量并说明每题自动提供可用领域卡摘要，完整定义按需查阅。预检不展示实际卡片内容

### Requirement: 在评测报告按维护集归属分析

宿主 SHALL 在一次读取内复用按环境固定比例和完整受管题集生成的题号索引，按受检题单投影归属。MUST NOT 向浏览器发送私有索引，按批重新切分，按当前授权、C 执行或其他批次推断归属。所有者可在单批与汇总选择全部、维护集或留出集，保留原始划分和实际执行条件差异。

#### Scenario: 单策略和同题对照

- **WHEN** 仅 A、仅 B、仅 C、没有 C、追加 C 或 C 失效时查看各策略或三种同题对照，切换分组并下钻
- **THEN** 按组更新选库、选对库后的 SQL、端到端 EX、有效题数、对照、用量及逐题记录，整体进度不变。未授权库也参与分组，归属不表示模型读过该题
- **AND** 按同批同题匹配，保留各自正式分母。仅双方可比题进入得失，配对成本仅计双方都对且该项齐全的题。下钻核对原判定与证据，可返回原范围，不触发控制动作

#### Scenario: 各策略的复核

- **WHEN** 在单次或汇总查看 A、B 或 C 的复核并筛选维护集归属
- **THEN** 只统计已发布的所选复核题，缺少依据时明确不可用。切换不改变整体复核进度、正式成绩和原预测
- **AND** 复核的题目来源、目标库或状态与判定不符时拒绝该来源，恢复原记录后可重查

#### Scenario: 部分覆盖和零执行

- **WHEN** 评测范围含未分配题、尚未冻结或零执行批次、单侧成绩或缺失和无效判分
- **THEN** 保留单侧成绩和未配对原因。可核实题单即使没有执行仍按组计缺口。无可靠依据的范围单列，不能虚构题号、成绩或重复计数

#### Scenario: 空组及来源失效

- **WHEN** 维护比例为 0% 或 100%，本批没有某组题目，或完整题集、授权依据或批次摘要无法核实
- **THEN** 空组明确无样本，零分母不显示正确率、净变化率或虚构成本。归属不可核实时只撤回受影响的归属，保留可用成绩和复核
- **AND** 刷新时撤回失效归属和不再匹配的展开项，恢复原文件后可重查，不迁移或回填历史记录

### Requirement: 按待办工作检查答题条件

单批及跨批计划 SHALL 仅对需要新答题的策略要求有效资料和可用的在线模型及镜像。MUST 保持题单、快照、已有工作核验及单写者边界。

#### Scenario: 只有待评分预测

- **WHEN** B 或 C 已有预测，原生说明或知识失效且在线模型不可用
- **THEN** 跨批预检显示零次答题和实际待评分数。可显式继续补评分、浏览成绩与回放，不请求答题、不改变预测或已发布成绩

#### Scenario: 同一执行既有待答题也有待评分

- **WHEN** 缺少可用答题资料、镜像或在线模型，前题尚无预测，后题有待评分的预测
- **THEN** 单批继续仍可补评已有预测。跨批预检列出新答题阻塞原因及仅补评分数量，允许明确选择继续。只授权补评分后即使答题条件恢复也不得新增答题，检查点仍覆盖原执行。后续作业完成其他题目不计作历史计划已完成工作

#### Scenario: 同范围策略独立检查

- **WHEN** 只有 B 缺少有效说明或只有 C 知识不可用
- **THEN** 仅阻塞该策略待答题项，仍可对其余可执行项预检并明确确认。保留预计调用数、待评分数和阻塞诊断

### Requirement: 在原题单上初始化全部或单个策略结果

结果初始化 MUST 覆盖所选数据集的所有模型、所有抽样范围和全部固定批次。「全部策略结果」包含 A、B、C，「单个策略结果」仅包含指定策略。系统 SHALL 保留抽样范围及顺序、题目分配、批次及原始受理依据、冻结题单、模型绑定和共享快照。知识、提案、变更与维护会话保持不变。

#### Scenario: 清空全部策略后仍按原题重跑

- **WHEN** 已有多个模型和抽样范围、部分分配的抽样范围、固定批次以及没有执行的批次，所有者确认「全部策略结果」后重开
- **THEN** 原抽样范围和批次仍可选择。各批标识、已分配与未分配题数、题号、顺序、快照和下一批抽样位置不变。各策略回到未创建、未运行状态，已判题数为零，不显示旧完成标记、准确率、对照或费用
- **AND** 重新预检只安排所选的已冻结范围。条件满足时，原来已完成或只差评分的题都需从头答题，不新建批次、不自动补齐未分配题、不自动启动

#### Scenario: 仅初始化 C，保留 A 与 B

- **WHEN** 同一环境的固定批次和不同范围中同时存在已完成、暂停、中断、失败、仅准备或从未创建的 C，所有者确认「单个策略结果」并选择 C
- **THEN** 移出全部 C 执行及其策略占用、尝试、预测与发布凭据、判分、复核、专属答题回放和作业。不存在 C 的批次不新增执行
- **AND** A、B 的执行标识、已答与已判进度、成绩、用量、回放、复核和可继续状态保持。A 与 B 的同题对照仍可用，涉及 C 的对照显示缺侧。选择 A 或 B 时遵守同一范围规则

#### Scenario: 混合计划和旧入口

- **WHEN** 同一历史计划包含多个策略，只初始化其中一个，且计划回执原来关联该策略的作业
- **THEN** 剩余作业保留原计划关联与可回查的受理依据，进度只计保留项。没有保留项的计划不再列出。不得把旧计划重放成新执行
- **AND** 旧预检不能重新受理已清除的目标。旧执行标识、回执、未决重试、详情、回放及复核入口不能恢复目标、读取其内容或指向后来新建的执行。其他策略原有命令的幂等性保持

### Requirement: Agent 复核与判定方法

工作台 SHALL 允许所有者独立选择 DSH 复核模型，在单批或汇总对一个或多个策略明确启动单题或批量复核，默认包括 EX 判对和判错的已评分题。保留原预测、成绩、复核历史与逐题理由、查询和会话。使用已有并行设置，支持暂停、继续及中断恢复。

#### Scenario: 启动和继续复核

- **WHEN** 已选择模型、执行和题号并确认启动后暂停或重启
- **THEN** 已完成题保留，显式继续时只处理未完成部分。单题查证失败不阻塞后续题目，失败项可继续。模型或工具运行失败不计入结论，浏览不调用模型

#### Scenario: 同题比较

- **WHEN** 选择 EX0 原始判定、EX1 扩展判定或指定模型和规则的 Agent 复核
- **THEN** 单策略、分组、同题比较和明细按所选方法展示，保留选库口径，复核正确率按三类正确数除以完成数，只配对同源同题双方均有判定的结果。明细可查三种结果与四类复核结论

#### Scenario: 并行进度与失败作业重试

- **WHEN** 同组有多个执行，一个失败，其他执行暂停
- **THEN** 所有者可单独重试失败作业，只领取该作业没有结论的题目，保留原受理顺序、模型和其他作业状态。整组继续仍可恢复所有未完成作业，重复回执不重复执行
- **AND** 每个执行启动或继续时读取评测并行题数，按上限并行并及时补位。页面展示设置和在途题，暂停停止领取并等在途题结束

#### Scenario: 补缺与查看历史

- **WHEN** 选择复核范围，或查看已经多次复核的答卷
- **THEN** 新建复核默认跳过已有结论的答卷，可显式包含这些答卷。若补缺预览后其他页面已发布所选题的结论，受理时拒绝过期范围，避免重复调用。仅有一条结论时直接显示判定及模型，多条时标明所选判定方法实际采用的一条，切换查看不改变统计。未采用的结论按需查看理由。重新复核仅针对本次选择，下一次新建默认补缺
- **AND** 同执行其他题发布时，不重复请求所选复核详情。详情只返回判定摘要、理由及是否可回放。主动刷新重新核验，权限或来源失效后撤下对应详情与回放

#### Scenario: 复核记录原生回放

- **WHEN** 所有者明确打开有查证记录的复核会话
- **THEN** 宿主核对作业、来源、题号和记录完整性，按脱敏后的已有记录生成或复用独立归档，以 DSH 只读对话和轨迹展示。旧记录同样适用，无模型会话的直接判定不提供回放
- **AND** 打开不调用模型或改写原记录。复用前须核验归档内容，拒绝截断或与原记录不符的回放。初始化结果时复核回放随所属执行移出，其他执行不受影响

### Requirement: 评测报告加载和复核局部刷新

报告 SHALL 在单次读取内合并公共目录检查，并以有界并行读取独立执行，保留原题序、逐文件核验、权限和来源隔离。页面 SHALL 仅在当前授权和匹配来源下复用当前结果页的汇总摘要。

#### Scenario: 读取多个策略
- **WHEN** 读取大批次或汇总，某侧记录失效
- **THEN** 每个执行至多扫描一次，失效侧撤回，其他侧顺序和成绩不变，公共目录或执行根被替换不能产生错误成绩

#### Scenario: 结果页切换范围
- **WHEN** 有可用汇总，从汇总切到对应单批或回到汇总
- **THEN** 可先展示带观测时间的已有摘要，同时重新核验。预览不授权操作，手动刷新仍重新读取。来源失效、访问被拒或新范围不匹配时不得回显旧摘要

#### Scenario: 仅复核进度变化
- **WHEN** 已有稳定报告，列表只发现其中若干执行的复核进度变化
- **THEN** 只重读这些执行并更新相关统计及对应展开详情，保留无关成绩。临时失败可重试，来源失效立即撤回，旧响应不得覆盖更新后的范围

#### Scenario: 复核更新中隔离故障和重新核验共享归属
- **WHEN** 多个执行同时出现复核进展，其中一侧暂时不可读
- **THEN** 可读侧正常更新，只延迟重试临时失败侧
- **AND** 新复核涉及此前撤回的来源，或局部报告发现维护集归属与原摘要不同，重新核验当前范围以恢复来源或统一更新归属

### Requirement: 容器单题答题预算
工作台 SHALL 在数据库快照准备完成后为每道容器答题提供 600 秒运行时限。外层请求等待 MUST 覆盖快照发布、单题答题和准备清理余量，保持原有取消、超时诊断与中断恢复。

#### Scenario: 单题运行超过原先五分钟
- **WHEN** 快照已准备，答题持续超过 300 秒且未满 600 秒，没有取消或其他错误
- **THEN** 允许继续执行，外层请求不因原有单题预算而提前关闭

#### Scenario: 到期或取消
- **WHEN** 单题运行达到 600 秒仍未结束或收到上层取消
- **THEN** 到期的未完成答题按原有运行超时处置，取消仍及时传递。独立复核和 SQLite 评分预算不变
