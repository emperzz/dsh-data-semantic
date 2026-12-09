## Context

前置交付是[第一阶段的浏览页面和授权接口](../../../../docs/bird-web-evaluation-roadmap.md#开发顺序)。从该阶段的验收记录确认原位 CLI 批次可读、状态和指标与静态 Dashboard 一致。新批次还需宿主私有写目录、可读的完整 BIRD Dev 和本地锁定镜像。仅答题需要可用的模型和匹配的凭据。已发布记录浏览及离线重评可以在模型和镜像不可用时验收。

| 当前已有的能力 | 复用入口 |
| --- | --- |
| 固定批次计划、尝试日志、串行执行、跨进程 SQLite 写锁、跳过已评分题、恢复预测和暂存评分，CLI 以 `limit` 停在题间 | [`createBatch`、`batchRuntime`、`runBatch`、`withWriterLock`](../../../../packages/semantic-eval/src/batch.ts) |
| 数据集私有评分字段与题干投影，以及 11 库检查、快照复制和指纹 | [`loadDataset`](../../../../packages/semantic-eval/src/bird.ts) · [`birdDatabases`、`stageSnapshot`、`fingerprintSnapshot`](../../../../packages/semantic-eval/src/snapshot.ts) |
| 答题镜像探测、模型描述、凭据装载、受限请求转发、实际完整执行验证及离线重评 | [`localAnswerImage`、`answerInContainer`](../../../../packages/semantic-eval/src/container.ts) · [`describeModel`、`modelConfig`](../../../../packages/semantic-eval/src/model-gateway.ts) · [`captureAnswer`、`scoreAnswer`](../../../../packages/semantic-eval/src/single.ts) · [`regradeBatch`](../../../../packages/semantic-eval/src/batch.ts) · [`scoreRun`、`showResult`](../../../../packages/semantic-eval/src/run.ts) |

现有 `runBatch` 每次调用才领取写锁。其内部在开始时验证版本和快照，随后逐题推进。现有 CLI 启动者负责进程存活，`--limit` 是固定上限。本阶段新增宿主任务记录、独立执行及动态题间门控。

## Goals / Non-Goals

落实[提案](proposal.md)与[增量规格](specs/bird-web-evaluation/spec.md)中的 Web 控制行为，沿用现行 [BIRD 执行、答题、续跑和重评规格](../../../specs/bird-offline-evaluation/spec.md)。CLI 原位批次在 Web 可浏览或作为离线重评来源，模型控制默认只对可证明配置来源的 Web 管理批次开放。

## Decisions

### 1. 配置、预检与批次创建

扩展第一阶段的宿主配置，保持 `version: 1` 和 `legacyBatches`。增加 `runRoot`（默认实例 `<DSH_HOME>/semantic-eval`）、`datasets: [{ id, label, datasetFile, dbRoot }]`、`models: [{ id, label, protocol, name, endpoint, credential }]`。所有文件和目录字段采用宿主绝对路径，保护配置、源数据和工作目录的本地权限。服务用不可预测的 `batch-<uuid>` 生成批次 ID，以规范路径 `<runRoot>/batches/<batchId>` 作为初次创建就固定的工作路径。注册 CLI 的规范路径与管理批次禁止重复登记。恢复使用相同 `runRoot` 及注册记录。默认路径仅在独占且受信的实例下使用，权限边界沿用第一阶段。

模型来自此配置的明确白名单。浏览器收到配置 ID、显示名和协议，能力与可用性可以降级反馈。建议把 `credential` 定义为 `{ kind: "env", variable }` 或 `{ kind: "dsh-ref", file, ref }`，分别指定宿主环境变量名或现有 DSH YAML 凭据的绝对文件路径和显式引用。环境型单模型可沿用 `BIRD_MODEL_API_KEY`。通过共享凭据解析复用现有校验，Web 必须按所选来源取密钥，禁止用全局环境变量遮蔽另一个模型的显式引用。保留 CLI 的现有凭据优先顺序。当前 DSH 会话所选模型不能隐式替代评测模型。批次冻结 `batchRuntime` 的协议、模型名、HTTPS 完整接口及镜像 ID，并保留指令和评分版本。模型配置同 ID 改了描述后拒绝向新端点续跑，同描述的凭据可轮换。私有评测文件按既有格式记录模型描述及必要路径，密钥和凭据引用只属于宿主凭据来源。浏览器 DTO、任务回执及日志不得泄露接口 URL、密钥、引用或路径。密钥仅在实际模型转发时由宿主读取。

预检只接受 `datasetId, modelId, questionIds`，按现有数据集和候选库规则验证，保留非负整数题号的输入顺序，拒绝空、重复或未知题。返回已验证的题数、候选库数和短期 `previewId`（建议 10 分钟有效）。将预检绑定到 ID、有序题号、题集内容摘要、候选库规范路径及文件稳定标识、模型描述，创建受理时验证绑定，工作者在复制前重新核对。使用 `createBatch` 自带的复制稳定检查和指纹发布检查，并对复制前后的预检源标识进行验证，确保 `batch.json` 发布前发现漂移。任一错误均提供明确原因。创建大快照在后台进行，使用现有镜像检查并记录本地镜像 ID。它与预检均无需模型凭据，也不请求模型。只有 `batch.json` 和目录结构完整发布后才呈现「待启动」。初始化中断且未形成可验证计划时，保留半成品供操作者排查，显式重建使用新目录和新 ID。

### 2. 任务控制复用原有逐题执行

数据流为 `工作台 → 所有者路由 → 持久操作回执与任务 → 宿主后台工作者 → semantic-eval 原有批次、容器与评分 → 原位发布 → 浏览投影`。建议用 Node 自带 `node:sqlite` 在 `<runRoot>/control.sqlite` 存放批次登记、状态版本、任务、暂停意图和幂等回执。只存控制信息及运行引用。计划、预测、尝试和评分仍以评测文件为准。SQLite 事务中的唯一键或条件更新负责同一批次只受理一个活动模型任务。默认同一实例串行执行后台任务。宿主 worker 与 Web 请求、浏览器和普通 DSH 会话生命周期独立。用 Node worker thread 隔离现有同步复制、磁盘与执行工作，异步唤醒队列，不把 HTTP 连接或客户端 abort 传给运行。构建出独立宿主 worker 入口并验证共享 SQLite 子进程资源定位。

工作者沿用 `runBatch`。新增在原批次写锁内的可选题目边界钩子，位于每个题目任何写入或恢复之前，下一题开始前检查并记录暂停意图与该题准入。这一步和暂停写入用短事务线性排序。已准入的题目继续到当前题的可持久边界，失败也视为这一题到界。工作者可对外提供当前题号和阶段，但这些状态不作计分依据。工作者退出本次 `runBatch` 并释放批次写锁后标记「已暂停」。排队中的任务可在领取前直接暂停。保留 CLI 的 `limit`、原异常语义及 `.writer.sqlite` 互斥。为宿主映射明确的忙错误，遇到 CLI 写锁时返回 `writer_busy`，不抢占，之后由操作者继续。控制库使用独立的进程生命周期锁锁定后台消费者，避免两个宿主共享同一目录时同时恢复。SQLite 文件系统须支持本地进程锁。`.writer.sqlite` 及消费者锁文件长期可在磁盘存在，锁有效性取决于连接与事务存活。

答题仍经 `captureAnswer`、`answerInContainer`、请求门和既有评分。容器仅使用题干、固定指令、三个只读 SQLite 工具和 11 库只读快照，新工作区及 DSH home 每题独立，只有经宿主校验的模型转发。探针可接收用于核验不可读的路径信息，原题集、说明、参考 SQL、目标库、评分目录、普通会话及密钥留在受保护边界内。快照源及评分与候选库重映射维持现行契约。禁止把 Web 配置、密钥或调用方的普通会话注入答题环境。运行预算来自已有容器和评分器，当前每道题容器限时 300 秒，最多转发 24 次模型请求。评分预算由 `scorer.limits` 冻结，页面没有预算覆盖控件。

### 3. 任务状态、重启和失败重试

| 管理批次状态 | 起点和后续 |
| --- | --- |
| `preparing` → `ready` 或 `prepare_failed` | 创建作业。核实已发布计划后可启动。准备失败须重新预检和创建。 |
| `queued` → `running` | 启动或继续成功受理，待工作者领取。领取并获得写者才显示运行中。 |
| `pause_requested` → `paused` | 当前已准入题完成或失败后停止，未领取的任务可直接暂停。最后一题已完成时显示最终结果。 |
| `completed` / `completed_with_failures` | 处理已结束。后者可能有基础设施失败，其中未发布结果的部分可继续。已发布的 `ex: null` 仍是发布结果，可另行离线重评。 |
| `interrupted` / `blocked` | 宿主中断或条件不满足。显示失败阶段与纠正方式，操作者显式继续。 |

模型、宿主和评分诊断沿用原记录。合法回答、无效提交、弃答及模型或宿主故障分别呈现。启动/继续前做宿主运行契约校验，之后由 `runBatch` 在调模型前核验当前指令、评分及快照。若这次只需补评已保存预测，保持 CLI 式延迟凭据解析和容器准备，即仅在 `Answerer` 实际需要运行时验证镜像和解析凭据。批次级错误按 `runtime_mismatch`、`snapshot_mismatch`、`writer_busy`、`image_unavailable`、`model_unavailable` 或 `orphan_unconfirmed` 等公开原因呈现。逐题故障落在原尝试记录。保留运行中对其他题的推进，禁止隐式重试同一失败题。显式继续可重试无发布评分的失败题。仅有发布评分时，继续无待办。

宿主重启先接管控制消费者锁，读取回执与原位发布文件，清理已失效的活动标记。核对已成功发布但尚未提交控制回执的准备、执行或离线重评，符合原记录和作业预期才补记完成。未完成的排队或运行类模型任务转到 `interrupted`，已有 `paused` 保持暂停，保留之前的暂停意图用于解释。无可验证发布的准备或重评标记失败，保留未发布产物，不复用其目录。重启不会自动调用模型。宿主正常关闭停止接收新运行，尝试在题间收尾。强制退出由同一套恢复处理。

答题前让宿主工作者为当前尝试持久记录容器身份（唯一名和宿主内部标签，先记后启动）。扩展 `answerInContainer` 支持这个受信任调用参数，CLI 仍使用其生成的默认名称。恢复前核实准备接管的镜像及容器记录，从本地 Docker 确认已退出，必要时只清理该任务可验证归属的孤儿容器，无法确认则阻止该任务再次答题。网络隔离下旧容器在负责转发的工作者消失后不能继续请求模型。使用已有批次恢复逻辑封闭未结束尝试，优先发布阶段性完整评分、为已保存预测补分、跳过已发布结果。若退出前的模型请求已发送但预测尚未发布，显式继续可能重新请求这题，页面应在继续前说明该边界。

### 4. Web API 与页面

沿用第一阶段的精确 owner-only 路由和三个读视图。增加 `GET view=options` 以获取配置选择列表和能力，`GET view=job&jobId=...` 获取受理状态。批次行及报告的 `batch` 可附 `revision, controlState, activeQuestionId?, actions, latestJobId?`。CLI 项的 `actions` 仅允许浏览及有条件离线重评。管理中的行在创建受理后可立即查询，报告要能表达「准备中」。详情继续由第一阶段的授权边界保护。

| POST 体中的 `action` | 入参及语义 |
| --- | --- |
| `preview` | `datasetId, modelId, questionIds`。200 返回 `previewId, planned, candidateDatabases, expiresAt`。 |
| `create` | `previewId, requestId`。持久预留固定批次 ID、目录和准备任务后返回 202。首次受理在验证预检有效期内。 |
| `start` / `pause` / `resume` | `batchId, expectedRevision, requestId`。请求进行合适的原子状态变更，返回受理后状态。不支持的状态返回 409，提示刷新。 |
| `regrade` | `batchId, requestId`。固定已有预测集合后，在独立任务和目录离线重评。 |

持久回执以 `requestId`（浏览器生成并对同一次提交重用的 UUID）记录规范化请求和作业 ID。重复 ID 同请求重放返回原作业及当前状态，即使预检过期或版本推进。不同内容复用 ID 或过时版本返回 409。不同 ID 并发修改同一批次，由活动任务唯一约束与版本比较裁定。POST 接受明确的 JSON 字段，拒绝路径、URL、评测预算覆盖、命令和未知参数。202 返回 `{ jobId, batchId, action, state, revision }`。400 参数错误，404 未知 ID，409 冲突或没有可重评预测，422 输入或批次不可用，503 评测服务或工作者不可用。所有失败遵循首阶段的公开错误体。已受理后出错用作业状态表示。作业查询返回最新状态、公开原因和存在时的重评发布 ID、计数及结果入口。建议重评结果使用 `GET view=regrade&jobId=...` 返回来源批次 ID、结果题行，`questionId` 可选用于读取一题。

页面用三个明确入口「查看结果」「离线重评」「运行模型」。选数据集和模型后，预检表单默认接受按逗号或换行排列的有序题号，宿主仍按数组逐项校验。预检和准备分别显示约束和加载状态。启动与继续显示模型、题数和是否可能重试未保存预测的题。执行时提供进度和暂停反馈，等待题目结束时保留原进度。「离线重评」显示已保存预测的覆盖范围及独立结果链接。无配置、无预测、正在准备、断线、配置/快照错误、暂停与重启中断各有明确反馈和可用动作。沿用第一阶段轮询，活跃的宿主管理作业建议每 2 秒，终态或页面隐藏时停止对该作业轮询，回到页面立即读取。离开或重返后从宿主列表查到原 ID 和状态。只在浏览器保存选择及未确认操作的幂等键，不把本地状态当作已受理证明。

### 5. 离线重评与文件分工

重评时在宿主只读选择一次已经原子发布的 `answer.json`，包含 `scoring_submission: null`，按计划顺序固定题号并持久化到作业，后到的预测留给下一次作业。可在 CLI 写入期间读这个已发布子集，读取过程中只接受完整文件，记录实际读取的集合。通过 `regradeBatch` 复用读取和评分，新增可选的固定题号参数，默认仍是 CLI 的全部已保存预测。作业运行时校验该集合和原快照。输出到 `<runRoot>/regrades/<jobId>`，以 `run.json.regraded_from` 和控制库的来源批次 ID 关联原批次。校验完整 `results.json`、源和题号集合后发布作业结果，断点恢复只认完整记录。一次失败作业的显式重试用新 ID 和新目录。对同一来源只允许一个活动 Web 重评，防止重复提交。有意启动另一次重评产生新结果。源目录中不创建新文件，不修改原预测、评分或尝试。仅重评不启用凭据和 Docker 路径。

| 位置 | 分工 |
| --- | --- |
| [`batch.ts`](../../../../packages/semantic-eval/src/batch.ts)、[`container.ts`](../../../../packages/semantic-eval/src/container.ts)、[`model-gateway.ts`](../../../../packages/semantic-eval/src/model-gateway.ts)、[`run.ts`](../../../../packages/semantic-eval/src/run.ts) | 增加可选题间检查点、可复用预检及固定重评输入、容器身份、显式凭据解析。`withSQLite` 目前走源代码默认 worker URL，宿主构建需显式接到 `sqlite-worker.js`，CLI 仍可直接运行源码。 |
| `packages/semantic-plugin/src/evaluation-jobs.ts`、`evaluation-worker.ts`（新增），第一阶段的 `evaluation-api.ts`、`evaluation-host.ts`，[插件构建](../../../../packages/semantic-plugin/build.mjs) | 持久任务控制、后台运行入口、owner-only 操作、作业与重评投影。 |
| 第一阶段的 `packages/semantic-fullpage/src/evaluation.tsx` 与新控制组件 `evaluation-controls.tsx` | 创建向导、任务控制、状态刷新、重评结果入口和窄屏交互。 |
| `tests/bird-evaluation-jobs.test.mjs`（新增），第一阶段的浏览测试及 [现有 CLI 批次测试](../../../../tests/semantic-eval-batch.test.mjs) | 并发与恢复回归、评测入口浏览器验收。见[任务](tasks.md)与[验收方案](acceptance.md)。 |

## Alternatives considered

| 决策 | 被否方案及原因 |
| --- | --- |
| 1. 显式配置、固定路径 | 使用浏览器提交路径和接口会扩大文件读取和模型凭据的目的地范围。浏览器从普通会话继承模型也无法确定续跑目的地。 |
| 2. 批次函数加题间钩子 | 反复启动 CLI `--limit 1` 会逐题重复完整哈希及锁获取，且难区分停机与 CLI 冲突。重写题队列会重复恢复逻辑。Web 请求直接等待则把存活绑定到连接。 |
| 3. 持久控制记录及显式续跑 | 内存队列在宿主重启后丢失受理。自动重启答题可能在操作者离开且上游已收取费用的情况下再次调用模型。 |
| 4. 沿用工作台接口 | 另设公共调度服务或单独登录会增加认证和部署边界。主动推送还涉及订阅恢复，现有题目级刷新适合轮询。 |
| 5. 独立离线评分 | 覆盖原评分会损失对照记录。把重评嵌进模型运行会引入不必要的凭据、镜像与模型可用性条件。 |

## Risks / Trade-offs

首次创建和续跑可能耗时或消耗大量磁盘，详见[真实批次验收记录](../../../../docs/bird-web-evaluation-roadmap.md#当前基线)。预检展示规模，后台工作者隔开复制与页面响应。在模型已接收请求但尚未保存结果时，无法由落盘记录确认上游计费结果。操作回执保证本地单写和单次发布，显式继续遵守上述模型重试语义。报告只能看到发布后的数据。

## Migration Plan

已有 CLI 批次仍按第一阶段的宿主配置原位读取。启用管理作业时新增宿主配置项和本地控制库，新路径由服务一次性确定。回退前先在题间停止工作者，保留控制库、原位批次和重评目录，原批次在相容版本及配置下仍能由 CLI 读取或继续。恢复部署时使用同一控制库和运行根目录。

## Open Questions

可按本文件默认值直接开发。实际数据集路径、可用模型、凭据来源、运行盘配额以及真实模型验收的费用授权由部署方确定。并发规模扩大、远程多用户和自动恢复计费运行需独立产品决策。
