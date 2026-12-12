# bird-web-evaluation Specification

## Purpose

让 DSH 实例所有者在语义工作台查看原位 BIRD 批次的已发布进度、报告和逐题诊断，保留与离线 Dashboard 一致的统计口径。

## Requirements

### Requirement: Browse approved BIRD batches at their original locations

「语义工作台 → 评测」 SHALL 列出宿主明确登记的 BIRD CLI 批次，并以稳定的批次 ID 在原位置读取已发布记录。列表和详情 MUST 受 DSH 所有者认证保护。浏览器 SHALL 只提交批次 ID 和受校验的题号或筛选条件。读取 SHALL 不改动批次文件，也不触发答题、评分或离线重评。

#### Scenario: Open an old CLI batch outside the workbench home

- **WHEN** 所有者在宿主登记一个位于其他目录、含已发布批次计划的 CLI 批次并打开「评测」
- **THEN** 可用稳定 ID 找到批次，查看原有进度及逐题结果
- **AND** 刷新、关闭并重新进入页面后仍可从列表找到该批次，原始快照路径及记录保持原样

#### Scenario: Refuse requests outside the operator boundary

- **WHEN** 未认证浏览器或非所有者身份访问评测接口，或所有者请求未登记的 ID、直接路径、路径穿越或已换成链接的批次记录
- **THEN** 宿主拒绝请求，且不披露路径、参考答案、轨迹、凭据或未授权批次的存在

#### Scenario: Handle absence and incompatible records

- **WHEN** 实例尚未配置评测、没有登记批次，或某个已登记批次缺失、尚未发布或格式无法读取
- **THEN** 页面区分该状态并给出可理解的反馈，其他可用批次仍可浏览
- **AND** 已移动的旧批次不会被自动迁移或重绑发现 ID

### Requirement: Display current BIRD progress and question diagnostics

工作台 SHALL 复用 BIRD 批次报告的指标定义和逐题判定，显示计划数、已发布数、有 EX 数、未完成数和基础设施失败数。三项准确率 SHALL 显示分子、分母及零分母状态。操作者 SHALL 能按目标库、难度、判定和失败原因筛选，展开题干、预测与目标库、预测与参考 SQL、尝试、诊断及已有用量。可用的答题过程 SHALL 从 DSH 会话记录加载。

#### Scenario: Observe progress while a batch runs

- **WHEN** 操作者打开工作台正在运行的批次，宿主先后发布一题预测与评分
- **THEN** 页面在刷新后逐步显示已保存的预测与已发布评分，未完成题及无 EX 的基础设施失败可与答错区分
- **AND** 未结束的尝试显示其记录状态，只有持有可信运行状态时才显示正在执行

#### Scenario: Match the offline Dashboard on mixed outcomes

- **WHEN** 同一批次含选错库、选对库但 SQL 错误、基础设施失败、未完成或缺失用量
- **THEN** 页面与同一观察点的静态 Dashboard 口径一致，并在无准确率或用量时明确显示缺失
- **AND** 多项筛选取交集，展开记录以文本呈现 SQL，无匹配时显示空态

#### Scenario: Restore the selected report after a transient failure

- **WHEN** 在已选批次上刷新临时失败，之后宿主恢复可读
- **THEN** 页面标示上次数据已过时，恢复后更新当前批次并保留适用的筛选和详情选择
- **AND** 认证失效时清除受保护的详情

#### Scenario: Return to an earlier sampled batch from the results page

- **WHEN** 同一数据集和模型在同一轮次完成了多个批次，操作者正在查看最新批次
- **THEN** 「评测批次」显示各工作台批次的创建时间和批次短号，操作者可选回较早的批次
- **AND** 页面显示所选批次的统计和逐题详情，查看过程不会触发模型请求或重新判分

### Requirement: Configure BIRD evaluation from the workbench

工作台 SHALL 在评测未配置时显示「评测设置」。只有 DSH 实例所有者 SHALL 能读取和保存设置。所有者 SHALL 能指定宿主 BIRD 题集及候选数据库目录，并通过宿主 DSH 模型目录选取已配置的模型。宿主 MUST 在保存前校验题集、库覆盖和所选模型路由，并显示题数和候选库数。设置接口 MUST 仅接收模型选项的标识，响应不得披露凭据值，保存过程不得调用模型。

#### Scenario: Configure a fresh instance through the browser

- **WHEN** 所有者在没有评测环境变量和登记文件的实例中填入有效的宿主题集、候选库目录并选择可解析的 DSH 模型
- **THEN** 保存显示题数和库数，运行模型页面立即出现相应选择，且宿主重启后仍可读取
- **AND** 此时上游模型请求数为零

#### Scenario: Reject invalid or concurrently changed settings

- **WHEN** 请求来自未授权浏览器，或使用无效路径、缺失或损坏的数据库、无效模型路由、额外模型地址或过期设置版本
- **THEN** 宿主拒绝保存并保留原登记、已发布批次和报告

#### Scenario: Save settings alongside an existing registry

- **WHEN** 所有者在显式宿主登记的实例保存 Web 数据集和选定模型
- **THEN** 已有的外部批次登记与运行目录仍可使用

#### Scenario: Replace a retired model and preserve an identified sampling pair

- **WHEN** 所有者为原题集与候选库选择 DSH 模型，且原选定配对可由已保存的设置或唯一登记确定
- **THEN** 复用对应的评测登记 ID，沿用已保存的每批题数，并从登记移除旧供应商配置
- **AND** 新批次使用所选 DSH 模型的调用绑定

#### Scenario: Retry after an unavailable run directory

- **WHEN** 评测运行目录不可用导致设置无法启用，随后宿主目录恢复可写且用户重试
- **THEN** 首次失败会说明原因，重试保存后可以立即预检并创建批次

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

### Requirement: Regrade saved predictions from the web without a model

工作台 SHALL 提供独立的离线重评动作，使用该操作选定的已保存预测和原快照生成来源可追溯的新评分记录。常规重评保留原批次。显式的错题修正使用独立重评结果发布当前判定，并保留预测、快照与原版判分。离线重评 MUST 不访问模型服务、模型凭据或答题容器。

#### Scenario: Regrade a partial batch with the model offline

- **WHEN** 原始题集与模型均不可用，但可读取原位批次快照及已保存预测
- **THEN** 所有者可重评已保存的子集，包括保存了无效提交的题和待补评分的题
- **AND** 工作台显示独立结果及来源，后续预测不会进入本次重评

#### Scenario: Refuse empty or invalid regrade inputs

- **WHEN** 批次没有任何已保存预测，或原快照不再匹配保存的映射和指纹
- **THEN** 返回可辨认的错误，原批次及已发布的离线重评保持原样

### Requirement: Reuse versioned database snapshots across workbench batches

工作台宿主 SHALL 按候选库内容在评测运行目录内发布版本化的只读快照。同一版本的管理批次 SHALL 引用同一套已发布的 11 个候选库。宿主 MUST 校验源数据及共享版本，确保并发请求、重试和宿主重启均使用完整发布的快照。浏览器 SHALL 继续通过登记选项创建批次。

#### Scenario: Share unchanged databases between batches

- **WHEN** 所有者基于同一套候选库创建两个不同题目清单的管理批次
- **THEN** 两个计划绑定同一个共享快照版本，且各自记录所选题及独立结果
- **AND** 运行目录只保留该版本的一份持久数据库文件

#### Scenario: Publish a new version after the source changes

- **WHEN** 已登记源库内容发生变更，且所有者重新预检并创建批次
- **THEN** 新批次绑定对应的新快照版本
- **AND** 历史批次在答题、续跑和重评时继续使用原数据库快照版本

#### Scenario: Recover shared snapshot preparation

- **WHEN** 多个批次请求同一新版本，或宿主在该版本发布前后退出
- **THEN** 重试后只发布一个完整版本，批次仅在快照可校验时进入可启动状态
- **AND** 预检与快照准备阶段不请求模型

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

### Requirement: Review the native DSH answer history for a BIRD attempt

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

### Requirement: Show a complete BIRD evaluation across execution batches

「查看结果」与「离线重评」SHALL 共用范围选择框，默认整轮，优先展示最近完成的可读评测，无完整评测时可展示进行中的轮次。页面 SHALL 每次仅显示一份报告，标明评测标识、来源、进度和版本差异，展示准确率与逐题记录。整轮完成要求预定题集每题恰有一个同策略正式 EX，不能用分配完毕或多策略拼接替代。独立批次须核实全题集覆盖才可作为整轮。选库、选对库后的 SQL 和端到端准确率 SHALL 按批次口径逐题合计分子与分母。

整轮正式报告 SHALL 按单一策略或历史原执行的持久化归属组织题目，详情与回放定位到实际执行。历史补跑保留批次入口。整轮重评 SHALL 取相同来源各执行最近成功发布的重评，每题至多一次，进度以整轮题数为分母，准确率按实际重评结果计算。选择批次时 SHALL 展示该批重评报告、记录和发起入口。读报告 MUST 沿用所有者保护，禁止请求模型或重新判分，失败时明确提示。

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

### Requirement: Workbench regrade with column projection

工作台 SHALL 使用列映射口径发布新判定，展示当前判定和原版 BIRD EX。所有者 SHALL 能发起批次错题修正，受理时只选取保存了预测、尚未使用当前评分规则且 EX 为零的题。新版评分可用时，批次、逐题和整轮查询使用修正后的判定。

#### Scenario: Review corrected judgments

- **WHEN** 所有者重评已有正式错题
- **THEN** 在离线重评页看到独立重评，在查看结果页看到修正后的判定和原版 BIRD EX
- **AND** 已按当前规则评分的题、已正确题、未评分题和缺少预测的题不进入这次错题重评

#### Scenario: Read regrades with different scoring versions

- **WHEN** 整轮的最新离线重评使用不同评分口径
- **THEN** 报告提示混合口径并标明各题评分口径

### Requirement: Refresh visible BIRD evaluation data independently

工作台 SHALL 独立刷新批次列表、所选范围的报告与当前展开的题目详情。工作台 SHALL 在评测内容可见时定期刷新，并允许手动刷新列表、报告和已展开的详情。

#### Scenario: Open or switch a question without reloading its report

- **WHEN** 操作者在已选批次或整轮报告中展开、切换或收起题目
- **THEN** 展开或切换只立即读取当前题目的详情，收起不发起读取
- **AND** 过时的详情响应不会显示在新题目中或恢复已收起的详情

#### Scenario: Suspend report polling while settings are visible

- **WHEN** 操作者从评测结果、运行模型或离线重评打开评测设置
- **THEN** 隐藏的评测视图停止轮询
- **AND** 返回评测时立即读取当前视图，包括仍展开的详情

#### Scenario: Follow the selected batch when polling the batch list

- **WHEN** 评测内容可见且操作者选中处于准备、排队、运行或请求暂停状态的批次
- **THEN** 批次列表在每次读取完成 2 秒后轮询
- **AND** 未选批次或选中其他状态的批次时使用 5 秒间隔，后台其他批次的状态不影响该间隔

### Requirement: Read BIRD batch reports without blocking the host

工作台 SHALL 在 DSH 宿主主线程之外执行单批报告的整批文件检查、读取、解析和报告生成。单批报告 SHALL 沿用既有授权、文件校验、评分口径、响应字段和错误语义。

#### Scenario: Respond to independent requests while a batch report is being read

- **WHEN** 已授权操作者发起单批报告读取，并通过独立连接读取资产列表
- **THEN** 资产列表可在报告读取期间正常返回

#### Scenario: Share one in-flight read for equivalent requests

- **WHEN** 同一实例收到同一批次且报告上下文相同的重叠请求
- **THEN** 请求共享一次整批读取并得到同一报告
- **AND** 一个页面断开时，其他请求仍可取得报告

#### Scenario: Read freshly published data after success or failure

- **WHEN** 上一次整批读取成功或失败后，操作者重新请求同一批次的报告
- **THEN** 工作台发起新的整批读取，并返回当前落盘状态或既有安全错误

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

### Requirement: Compare two executions question by question

工作台 SHALL 在同一批次任选两次执行，显示全题覆盖、可用判分的分子分母、评分口径、运行条件和按题配对结果。报告 SHALL 区分双方皆对、仅左对、仅右对、双方皆错，以及不可配对的原因。逐题支持核对两侧选库、SQL、诊断、耗时、token 和工具次数，可用统计须说明样本数。

#### Scenario: Compare mixed outcomes

- **WHEN** 左右结果覆盖四种同口径配对，另有基础设施故障、未完成或评分版本不一致的题
- **THEN** 每道计划题恰有一行，四格仅计双方均有同口径判分者，其余显示两侧状态和原因；可从行进入相应尝试
- **AND** 缺失用量显示未知，零分母显示不可用，不触发模型或重评

#### Scenario: Identify changes in the comparison conditions

- **WHEN** 选定两次执行的模型、调用限制、镜像、指令或逐题评分版本存在差异或未知
- **THEN** 报告展示差异；不同评分版本的当前 EX 不直接计算同口径配对变化，可选择双方可核验的共同评分口径

### Requirement: Preview and run native-document B on a fixed batch

工作台 SHALL 在已有批次提供 B 执行预检，展示资料版本、库表列覆盖与诊断，以及拟运行条件，已选择 A 时可对照其条件。所有者 SHALL 可确认有效版本并显式执行。预检、准备及查看资料 MUST 不调用模型。

#### Scenario: Run only B on a sampled batch

- **WHEN** 在没有任何执行的抽样批次预检并确认 B，随后显式启动
- **THEN** 只创建 B，模型仅收到 B 契约，无 A 记录、调用或占位成绩
- **AND** 无有效资料、确认前资料变化或绑定版本损坏时阻止相应操作，绝不回退 A

#### Scenario: Add B after a completed A

- **WHEN** 所有者选择已完成 A 的批次，预检说明并确认 B，随后启动模型
- **THEN** B 使用同一题单、数据库映射和快照，历史 A 可复用；批次显示两份独立结果和各自执行条件

### Requirement: Explain document access and cost in a paired comparison

工作台 SHALL 提供全题 A/B 对照、逐题实际返回的说明和文档查阅统计，并对双方均答对的题提供同题成本比较。查阅记录 MUST 来自相应执行与尝试的工具证据。

#### Scenario: Include unread and unsuccessful reads

- **WHEN** 一些 B 题读到说明，一些跳过、只收到空结果、读取失败、尚未运行或缺少轨迹
- **THEN** 全部题列入覆盖报告，显示实际取得有效说明的题数/分配题数、已尝试、调用过、未完成及轨迹缺失的题数。各组准确率继续使用已定义的 EX 分母
- **AND** 仅匹配本次资料版本且已传给模型的有效说明计入查阅，同题重试和重复读取只计一题
- **AND** 展开一题可核对每次尝试的请求范围、结果状态、实际返回的原文或可复原引用，并可打开该次 DSH 回放

#### Scenario: Compare cost at equal answer quality

- **WHEN** 两组的同口径结果包含双方均正确题与单侧正确题，部分 token 或耗时缺失
- **THEN** 总览保留全部分配题的两侧表现、退化与改善；双方均正确子集按指标仅用双侧均有记录的同一批题比较，并标注各指标的有效题数
