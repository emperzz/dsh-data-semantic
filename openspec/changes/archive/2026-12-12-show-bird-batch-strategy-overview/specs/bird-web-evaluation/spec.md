## MODIFIED Requirements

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
- **THEN** 已有的现行登记配对与运行目录仍可使用

#### Scenario: Replace a retired model and preserve an identified sampling pair

- **WHEN** 所有者为原题集与候选库选择 DSH 模型，且原选定配对可由已保存的设置或唯一登记确定
- **THEN** 复用对应的评测登记 ID，沿用已保存的每批题数，并从登记移除旧供应商配置
- **AND** 新批次使用所选 DSH 模型的调用绑定

#### Scenario: Retry after an unavailable run directory

- **WHEN** 评测运行目录不可用导致设置无法启用，随后宿主目录恢复可写且用户重试
- **THEN** 首次失败会说明原因，重试保存后可以立即预检并创建批次

### Requirement: Regrade saved predictions from the web without a model

工作台 SHALL 提供独立的离线重评动作，使用该操作选定的已保存预测和原快照生成来源可追溯的新评分记录。重评 MUST 明确指定执行，独立发布并保留预测、快照与原判分。离线重评 MUST 不访问模型服务、模型凭据或答题容器。

#### Scenario: Regrade a partial batch with the model offline

- **WHEN** 原始题集与模型均不可用，但可读取原位批次快照及已保存预测
- **THEN** 所有者可重评已保存的子集，包括保存了无效提交的题和待补评分的题
- **AND** 工作台显示独立结果及来源，后续预测不会进入本次重评

#### Scenario: Refuse empty or invalid regrade inputs

- **WHEN** 批次没有任何已保存预测，或原快照不再匹配保存的映射和指纹
- **THEN** 返回可辨认的错误，原批次及已发布的离线重评保持原样

### Requirement: Compare two executions question by question

工作台 SHALL 在同一批次对照 A 和 B 执行，显示全题覆盖、可用判分的分子分母、评分口径、运行条件和按题配对结果。报告 SHALL 区分双方皆对、仅 A 对、仅 B 对、双方皆错，以及不可配对的原因。逐题支持核对两侧选库、SQL、诊断、耗时、token 和工具次数，可用统计须说明样本数。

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

- **WHEN** 评测内容可见且操作者所选批次正在准备，或该批次有处于准备、排队、运行或请求暂停状态的策略执行
- **THEN** 批次列表在每次读取完成 2 秒后轮询。已冻结的父题单保持冻结状态
- **AND** 未选批次、执行暂停或结束且所选批次没有其他活动时使用 5 秒间隔，后台其他批次的状态不影响该间隔

### Requirement: Read BIRD batch reports without blocking the host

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

### Requirement: Preview and run native-document B on a fixed batch

工作台 SHALL 在已有批次提供 B 执行预检，展示资料版本、库表列覆盖与诊断，以及拟运行条件，已选择 A 时可对照其条件。所有者 SHALL 可确认有效版本并显式执行。预检、准备及查看资料 MUST 不调用模型。

#### Scenario: Run only B on a sampled batch

- **WHEN** 在没有任何执行的抽样批次预检并确认 B，随后显式启动
- **THEN** 只创建 B，模型仅收到 B 契约，无 A 记录、调用或占位成绩
- **AND** 无有效资料、确认前资料变化或绑定版本损坏时阻止相应操作，绝不回退 A

#### Scenario: Add B after a completed A

- **WHEN** 所有者选择已完成 A 的批次，预检说明并确认 B，随后启动模型
- **THEN** B 使用同一题单、数据库映射和快照，此前的 A 仍可查看。批次显示两份独立结果和各自执行条件

## REMOVED Requirements

### Requirement: Show a complete BIRD evaluation across execution batches

**Reason**: 仅支持冻结题单和独立策略执行，取消旧结果兼容路径。

**Migration**: 使用「Show a single strategy across BIRD round batches」的现行入口。旧运行目录不自动迁移或改写。

### Requirement: Browse approved BIRD batches at their original locations

**Reason**: 仅支持冻结题单和独立策略执行，取消旧结果兼容路径。

**Migration**: 使用「Browse managed BIRD batches in the configured evaluation store」的现行入口。旧运行目录不自动迁移或改写。

### Requirement: Workbench regrade with column projection

**Reason**: 仅支持冻结题单和独立策略执行，取消旧结果兼容路径。

**Migration**: 使用「Publish independent column projection regrades」的现行入口。旧运行目录不自动迁移或改写。

### Requirement: Manage executions within the selected BIRD batch

**Reason**: 仅支持冻结题单和独立策略执行，取消旧结果兼容路径。

**Migration**: 使用「Manage one execution per strategy within the selected batch」的现行入口。旧运行目录不自动迁移或改写。

## ADDED Requirements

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
- **THEN** 单侧读取故障有提示且不遮蔽另一侧，刷新可恢复，不同冻结来源不可配对，运行或暂停中的部分成绩仍可查看

#### Scenario: Verify the frozen parent on every report read

- **WHEN** 固定或抽样批次已发布执行和成绩，磁盘上的冻结题单丢失、被替换、变为链接或不再匹配控制库冻结摘要
- **THEN** 批次总览、单执行报告、对照、题目详情、所涉整轮报告和重评均拒绝返回成绩，说明冻结题单无法核验。直接按作业查询的重评及其成绩摘要也不得绕过检查。不得受理新的重评
- **AND** 结果目录按受影响的来源标记不可用，缓存完成时间不能跳过核验。无关批次和其他轮次可读。恢复原题单后，同一读取器刷新即恢复，不需要原始数据集、在线模型、重新评分或重启

### Requirement: Drill down from a batch to its BIRD answer evidence

总览 SHALL 支持进入单策略逐题记录、全部配对、四种配对结果与不可比原因，逐题核对两侧 SQL、判定、用量、实际说明、尝试与原生会话。控制和重评 SHALL 标明实际执行。浏览 MUST 只使用经过所有者授权的受检报告和所选题目详情，不请求模型、不写历史文件、不在宿主主线程逐题扫描整个批次。

#### Scenario: Navigate without losing the selected scope

- **WHEN** 从单侧或差异分类进入一题，切换策略、口径、关闭回放、返回上层或等待刷新
- **THEN** 保留批次和仍适用的筛选与题目选择，详情和会话与所示执行一致。前一批次、前一执行和已收起题目的响应不覆盖当前选择
- **AND** 切换批次后重置旧筛选，运行、暂停、继续和重评只作用于明确显示的执行，窄屏可核对两侧
- **AND** 在仅 B 对的分类中展开一题，返回总览后进入全部，该题仍展开。切换到不含此题的分类时收起

#### Scenario: Read only the evidence in view

- **WHEN** 页面打开批次、切换配对分类、展开或切换题目
- **THEN** 批次总览复用已投影的逐题摘要，分类切换不批量取详情，展开仅取对应题号的单侧或双侧详情
- **AND** 同上下文的重叠整批读取共享工作，权限失效清空受保护报告、证据和回放

#### Scenario: Preserve the last authorized report only during a transient service failure

- **WHEN** 报告 worker 启动、通信或运行临时失败，随后恢复
- **THEN** 宿主返回不披露内部错误的 503，页面标记上次数据已过时并保留同一范围的筛选和展开，刷新恢复。真实来源缺失或校验失败时拒绝继续展示该来源成绩
- **AND** 401 或 403 清空受保护的报告、详情、回放与操作。重新获得授权后只按当前范围重新读取

### Requirement: Show a single strategy across BIRD round batches

「查看结果」与「离线重评」SHALL 共用范围选择框，默认整轮，优先展示最近完成的可读评测，无完整评测时可展示进行中的轮次。整轮与离线重评 SHALL 每次仅显示一份报告，标明评测标识、来源、进度和版本差异，展示准确率与逐题记录。整轮完成要求预定题集每题恰有一个同策略正式 EX，不能用分配完毕或多策略拼接替代。独立批次须核实全题集覆盖才可作为整轮。选库、选对库后的 SQL 和端到端准确率 SHALL 按批次口径逐题合计分子与分母。

整轮正式报告 SHALL 按单一策略的持久化归属组织题目，详情与回放定位到实际执行。整轮重评 SHALL 取相同来源各执行最近成功发布的重评，每题至多一次，进度以整轮题数为分母，准确率按实际重评结果计算。选择批次时，「查看结果」SHALL 先展示该批策略总览，「离线重评」SHALL 展示明确执行的重评报告、记录和发起入口。读报告 MUST 沿用所有者保护，禁止请求模型或重新判分，失败时明确提示。

#### Scenario: Publish the same scores as one batch and as multiple batches

- **WHEN** 两轮以相同的正式逐题判分覆盖相同题集，其中一轮拆成不同大小的多个批次
- **THEN** 两轮三项准确率的分子和分母分别相同

#### Scenario: Switch between round and batch reports

- **WHEN** 操作者打开查看结果或离线重评，随后切换到一批并返回整轮
- **THEN** 页面展示整轮单一来源报告，切至批次时按页面展示策略总览或指定执行重评，返回整轮后仍是单一来源报告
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

#### Scenario: Require an explicit strategy on a scored round

- **WHEN** 轮次或全量固定批次已有策略执行
- **THEN** 整轮报告和重评请求必须带实际策略，缺少策略时拒绝请求，页头显示来源及短号。尚无执行的轮次只查询分配

#### Scenario: Browse independently recorded and unavailable results

- **WHEN** 有可核实覆盖的独立批次、部分覆盖的固定批次或读取故障
- **THEN** 可核实的独立批次可作为整轮，其他批次可从批次入口浏览，读取故障有明确反馈

#### Scenario: Detect an unavailable score in an earlier batch

- **WHEN** 操作者已打开整轮报告，一个早期批次的已发布评分暂时不可读
- **THEN** 工作台在刷新后标明整体结果不可用，恢复读取后重新显示报告

#### Scenario: Aggregate regrades without filling missing coverage

- **WHEN** 一轮的部分批次已有独立重评，其中一批重复重评
- **THEN** 整轮仅汇总各批最近成功的一次，展示题集覆盖和已重评明细
- **AND** 选择批次可查看该批各次重评记录，离线重评保留当前判定和原预测

### Requirement: Browse managed BIRD batches in the configured evaluation store

「语义工作台 → 评测」 SHALL 仅从当前管理目录读取冻结批次和所属执行，以稳定的批次 ID 和执行 ID 定位。列表和详情 MUST 受 DSH 所有者认证保护。浏览器不得提供报告路径。读取不改变批次或发起答题、评分和重评。

#### Scenario: Refuse incompatible evaluation storage without migration

- **WHEN** 登记包含外部旧批次、存有批次记录却没有控制库，或控制库缺少现行列、含原执行或无策略补跑
- **THEN** 宿主明确拒绝启用，不升级、清空、改写旧记录或启动作业。现用登记可省略 `legacyBatches` 或保留空数组。已有 P0 轮次、批次、每批题数及执行可继续使用

#### Scenario: Check required control and sampling structures before any write

- **WHEN** 已有运行盘缺少控制或抽样必需表、字段（包括 `execution_links.plan_digest`）、主键或单写者唯一约束，或必需的表被视图替代
- **THEN** 在更改日志模式、建表、开启消费或恢复作业之前以只读方式拒绝，返回不支持该运行盘的诊断，控制库字节与目录清单保持原样
- **AND** 合法空目录或空白数据库可初始化，P0 和 P1 的正常结构均可重开，不依赖逐题结果文件可用或联网

#### Scenario: Refuse requests outside the operator boundary

- **WHEN** 未认证浏览器或非所有者身份访问评测接口，或所有者请求未登记的 ID、直接路径、路径穿越或已换成链接的批次记录
- **THEN** 宿主拒绝请求，且不披露路径、参考答案、轨迹、凭据或未授权批次的存在

#### Scenario: Handle absence and incompatible records

- **WHEN** 实例尚未配置评测、尚未生成批次，或某个管理批次缺失、尚未发布或格式无法读取
- **THEN** 页面区分该状态并给出可理解的反馈，其他可用批次仍可浏览
- **AND** 已移动的批次不会被自动迁移或重绑发现 ID

### Requirement: Publish independent column projection regrades

工作台 SHALL 使用列映射口径发布独立重评，展示当前判定和原版 BIRD EX，保存评分版本和执行来源。

#### Scenario: Keep official and regraded scores separate

- **WHEN** 同一执行保存预测后发起重评
- **THEN** 查看结果保留正式评分，离线重评独立展示重评判定、原版 EX 和评分版本。旧错题回写参数被拒绝

### Requirement: Manage one execution per strategy within the selected batch

工作台 SHALL 在固定与抽样批次提供一致的策略选择。A 与 B 都须显式选择、准备并单独启动。每个批次每个策略最多新建一份成功发布的执行，MUST 复用冻结输入，不分配新题。控制、报告、重评、详情与回放 SHALL 校验所属关系和权限。

#### Scenario: Add an execution to a fixed or sampled batch

- **WHEN** 对零执行批次选择 A 或 B，确认准备，随后显式启动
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
