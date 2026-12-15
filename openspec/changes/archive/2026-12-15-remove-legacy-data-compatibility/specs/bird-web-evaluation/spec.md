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

#### Scenario: Match only current DSH registrations

- **WHEN** 选择与现行登记提供商和模型相同的 DSH 路由
- **THEN** 复用该登记 ID 和配对的每批题数。新路由使用其自身的 DSH 标识
- **AND** 非 DSH 模型登记必须拒绝，不继承或覆盖原模型

#### Scenario: Retry after an unavailable run directory

- **WHEN** 评测运行目录不可用导致设置无法启用，随后宿主目录恢复可写且用户重试
- **THEN** 首次失败会说明原因，重试保存后可以立即预检并创建批次

### Requirement: Browse managed BIRD batches in the configured evaluation store

「语义工作台 → 评测」 SHALL 仅从当前管理目录读取冻结批次和所属执行，以稳定的批次 ID 和执行 ID 定位。列表和详情 MUST 受 DSH 所有者认证保护。浏览器不得提供报告路径。读取不改变批次或发起答题、评分和重评。

#### Scenario: Refuse incompatible evaluation storage without migration

- **WHEN** 登记包含外部旧批次、存有批次记录却没有控制库，或控制库只支持 A/B、含多余的 graded 列、缺少策略非空约束或父批次外键，或存在无绑定执行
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

### Requirement: Drive BIRD selection and reporting from built-in strategies

工作台 SHALL 以同一组内置策略确定可选项、顺序、预检要求、执行身份、正式进度、统计与下钻。比较方向 MUST 由明确的策略对确定。内置 A、B、C，按声明顺序以较早一侧为基准。未知策略和不符合策略要求的凭单 MUST 拒绝。

#### Scenario: Add C to a current store with existing results

- **WHEN** 在现行控制库有 A 或 B 成绩的批次准备 C
- **THEN** 原题单、快照、原执行及判分保持，C 可独立启动、统计、定向对照和重评，同策略不可重复创建

#### Scenario: Bind a description preview to its intended strategy

- **WHEN** 请求原生说明预检、确认执行或准备已受理的执行
- **THEN** 预检只允许明确指定 B 或 C，请求缺少策略时拒绝。凭单、确认和准备的策略须一致，旧凭单缺少策略时要求重新预检，不发布执行或请求答题
