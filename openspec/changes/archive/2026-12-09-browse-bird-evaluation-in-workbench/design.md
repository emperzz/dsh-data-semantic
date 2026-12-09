## Context

本阶段交付真实 DSH Web 的可独立验收入口。实现前从[总入口](../../../../docs/bird-web-evaluation-roadmap.md)读取基线及交接顺序。浏览只需要锁版宿主、符合当前格式的已发布批次和实例所有者授权。真实模型、原始题集、Docker 和可用快照均不是打开历史报告的前置条件。

| 当前已有的能力 | 复用入口 |
| --- | --- |
| CLI `batch-create` 接收任意输出路径，`batch-dashboard` 在给定观察点导出报告。批次根目录包含 `batch.json`、`snapshot/`、`questions/<id>/attempts/`、已发布的 `answer.json` 和 `score/results.json` | [CLI](../../../../packages/semantic-eval/src/cli.ts) · [`createBatch`、`readBatch`、`readItem`、`readPlan`](../../../../packages/semantic-eval/src/batch.ts) |
| 普通 SQLite 发现 ID 的前缀绑定数据源类型与规范路径，评分侧批次映射以快照路径为数据源 | [`sqliteDiscoveryId`](../../../../packages/semantic-core/src/sqlite/sources.ts) · [`stageSnapshot`、`fingerprintSnapshot`](../../../../packages/semantic-eval/src/snapshot.ts) |
| 静态报告已有汇总、判定与尝试显示，以及工具和用量投影 | [`summarizeBatch`、`reason`、`exportDashboard`](../../../../packages/semantic-eval/src/dashboard.ts) |
| DSH 全页 bundle 启用工作台原生面板，宿主用 `ctx.connection.fetch.register` 注册精确路径，前端用相对基址同源读取 | [宿主入口](../../../../packages/semantic-plugin/src/host.ts) · [全页 bundle](../../../../packages/semantic-fullpage/host.mjs) · [`WorkbenchPanel`](../../../../packages/semantic-fullpage/src/workbench-panel.tsx) · [`requestWorkbench` 与 `useWorkbenchQuery`](../../../../packages/semantic-plugin/src/proposal-reviews.tsx) |

## Goals / Non-Goals

从既有工作台直接浏览原位 CLI 批次及已发布结果。第一阶段的读面供下一阶段直接挂接宿主管理的任务。以现有静态 Dashboard 和工作台数据源页作为信息和交互参考，任务控制见[第二阶段](../../../../docs/bird-web-evaluation-roadmap.md#开发顺序)。

## Decisions

### 1. 显式登记原位批次和所有者授权

建议以 `semantic-workbench` 的可选宿主配置 `evaluationConfigFile` 指向一个绝对路径 JSON。开发 profile 在 [dev.patch.yml](../../../../scripts/dev.patch.yml) 中接入 `SEMANTIC_EVAL_CONFIG`。本阶段配置格式为 `{ version: 1, legacyBatches: [{ id, label, path }] }`。用 `legacy-<持久别名>` 作公开 ID，限制为小写 ASCII 字母、数字及连字符，校验唯一 ID、非空标签和唯一规范目录。路径由操作者在宿主配置，可在实例目录之外。批次目录及配置由该实例的可信操作者维护。未配置显示引导，配置损坏返回评测专属错误，工作台其余页仍可加载。受支持的配置更新路径是修改宿主文件后重载实例。

宿主读取时先通过 ID 查本地登记，拒绝任意路径入参。校验登记本身、批次根、读取涉及的目录和文件均符合预期类型，拒绝符号链接、Windows junction 及带路径逃逸的目标，并校验规范路径及包含边界。题号来自已验证计划，尝试目录只接受合法数字序号。登记路径在运行期间被改指、消失或不可读时返回批次不可用。记录中 `source.dataset`、`source.databases` 等历史路径仅作评测内部记录，读接口不跟随它们。登记只增加引用。复制、重命名或移动原批次都会改变发现 ID 的路径绑定。浏览只展示已发布事实，可在快照离线时读出历史结果。对仍按原结构存放但已搬迁的记录，可由快速校验检测带快照路径的发现 ID 与当前规范路径不符，显示位置不匹配。禁止自动修正。后续执行及重评另作完整指纹校验。

锁定的 DSH `@deepseek-ai/dsh-client-connection` 由 Web 载体完成认证。安装依赖后可查看其 `src/rpc-host.ts` 中 fetch 路由的 `peer.principal.kind === 'owner'` 检查及 `src/api-request-trust.ts` 的请求来源约束。使用该 owner-only 路由，禁止把端点装到静态服务或注册成 Agent 工具。实现验收发送未经凭据、来源不合规及可用的非所有者请求，核实授权在读取前生效。基线部署为本机受信任的单所有者实例，由操作者保护 DSH 启动 URL、配置、报告及运行目录。若要与弱信任的普通会话或其他用户共用环境，宿主认证本身无法隔离其他进程或宿主文件工具，需先部署独立账户或等效的操作系统文件边界。该场景的权限模型留给单独的部署决定。

参考 SQL、题干、原始答复与工具参数仅在所有者按题展开时按字段返回。DTO 不含绝对路径、模型接口、凭据引用、私有探针路径、原始传输内容或上游响应正文。故障显示使用稳定错误码和可公开的诊断，旧记录的自由文本错误需净化，无法安全投影时仅显示分类及阶段。报告响应 `Cache-Control: no-store`。页面用文本节点呈现原始内容，诊断和报告正文不写浏览器存储、不自动发送给普通助手。

### 2. 直接投影发布记录

数据流为 `DSH Web → owner-only 读接口 → 授权批次定位 → semantic-eval 只读投影 → batch.json / 逐题已发布记录`。建议从静态 Dashboard 抽出与 HTML、CSS 无关的共享报告函数，让 Web 和 CLI 调用同一份状态和指标逻辑。沿用 [BIRD 现行报告要求](../../../specs/bird-offline-evaluation/spec.md#requirement-read-only-bird-batch-dashboard) 的分子、分母定义。实现时核对 `summarizeBatch` 的细节，选库分母包含已发布但 EX 为 `null` 的评分，有 EX 数只计 `0/1`，未完成数为计划数减有 EX 数和基础设施失败数。基础设施失败包括 `ex: null` 的已发布结果，或无已发布结果且最近结束尝试为模型或宿主故障。对同一题的多次尝试只计一次。三项指标返回整数分子和分母，零分母显示「—」。

已发布评分优先，状态由现有 `readItem` 推导为 `graded`、`pending`、`awaiting_score` 或 `infrastructure_failure`。独立保留预测是否已保存及尝试的 `answer/score` 阶段、开始和结束时间、`scored/interrupted/model_error/host_error`、公开诊断与结果 `status/ex`。未结束尝试只显示「尚无结束记录」。答题耗时优先用答题证据的耗时，评分/恢复尝试耗时按已有记录显示，两者保持粒度。token 显示输入、输出及适用的缓存字段，同时显示有输入输出用量的请求数和总请求数。缺值显示「未取得」，已上报的零保留为零。保持现有按错误阶段区分的失败原因。

列表可使用计划元信息和可读性检查，报告才投影题行与汇总，详情按题号读取。为隐藏的或未选批次避免加载逐题轨迹。优先沿用共享读取逻辑，必要时给 `readBatch` 增加轻量汇总读取和按题读取入口。使用已存在的原子发布边界，排除尝试中的临时评分目录。不要求多个文件的全局快照，单次响应只展示已发布数据，下一次刷新收敛。纯读无需写锁、镜像、模型配置或全量快照哈希。

### 3. 宿主接口、UI 与下一阶段契约

在 `ctx.connection.fetch.register` 注册精确路径 `/api/semantic-workbench.evaluation`，前端基于 `document.baseURI` 组装相对 URL。以下 GET 操作采用 TypeScript DTO。

| 查询参数 | 200 响应与行为 |
| --- | --- |
| `view=batches` | `{ configured, batches: [{ batchId, label, origin, availability, createdAt?, planned? }], observedAt }`。初期 `origin` 为 `cli`，后续新增 `managed`。不可用批次留在列表并附公开原因。 |
| `view=report&batchId=...` | `{ batch, summary, rows, observedAt }`。`summary` 复用 `summarizeBatch`，题行按计划顺序返回 `questionId, targetDb, predictedDb?, difficulty, state, verdict?, reason?, ex, predictionSaved`，按目标库、难度、判定、失败原因可在客户端组合筛选。未判定为 `null` 且状态与计数按源记录确定。 |
| `view=question&batchId=...&questionId=...` | `{ batchId, question, attempts, answer?, result? }`。返回题干、目标与预测库及公开发现 ID、预测与参考 SQL、判定和诊断、工具名称/状态及允许的参数、时间与用量。历史缺列按缺失语义显示。 |

非法查询为 `400 invalid_request`，未知 ID 和无对应题目为 `404 not_found`，已登记记录格式坏或缺失为 `422 batch_unavailable`，配置或宿主读取异常为 `503 evaluation_unavailable`。业务错误体为 `{ code, message }`，认证 `401/403` 交给 DSH。本阶段只有 GET。下一阶段保持批次 ID、三种读视图与指标兼容，扩展可用性和任务状态，在同一授权路由添加 POST 控制。

在工作台业务导航添加「评测」。先列批次，再展示选中批次的进度、指标、筛选表格和可键盘展开的逐题区。使用工作台现有明暗主题、状态反馈及窄屏布局，长 SQL 在详情内部换行或滚动。建议选中且可见时串行低频轮询，默认每 5 秒刷新已选 CLI 报告。切回、重新聚焦或手动刷新时立即读，切换批次时取消旧请求。仅保存允许的选择 ID 和筛选，不保存报告。首屏和展开各有加载、空结果、失败与重试反馈，已有数据刷新失败时标注过时。遇到失去权限或登记的批次被移除时清除当前敏感详情。

### 4. 实现文件与验收归属

| 位置 | 分工 |
| --- | --- |
| `packages/semantic-eval/src/report.ts`（新增），[Dashboard](../../../../packages/semantic-eval/src/dashboard.ts) 与[批次读取](../../../../packages/semantic-eval/src/batch.ts) | 共用报告投影与判定，保留当前导出入口和批次记录格式。 |
| `packages/semantic-plugin/src/evaluation-api.ts`、`evaluation-host.ts`（新增），[宿主入口](../../../../packages/semantic-plugin/src/host.ts) 与[宿主构建](../../../../packages/semantic-plugin/build.mjs) | 浏览器安全 DTO 与路径常量、所有者宿主适配、登记校验与发行构建。使 eval 依赖进入宿主构建并核对已有 `sqlite-worker.js` 的定位。浏览器只进口 DTO/常量。 |
| `packages/semantic-fullpage/src/evaluation.tsx`（新增），[业务导航](../../../../packages/semantic-fullpage/src/workbench-panel.tsx) | 页面、选择、轮询、分项加载和文本详情。 |
| `tests/bird-evaluation-web.test.mjs`、`tests/bird-evaluation.browser.mjs`（新增） | 合成读边界和真正锁版 DSH 的浏览回归。步骤和完成定义见[任务](tasks.md)及[验收方案](acceptance.md)。 |

## Alternatives considered

| 决策 | 被否方案及原因 |
| --- | --- |
| 1. 显式登记 | 扫描用户主目录或让浏览器传任意路径会扩大敏感文件范围。复制导入会改变路径派生 ID，破坏续跑或重评，且多占一份快照。 |
| 2. 直接投影 | 嵌入现有 HTML 只能得到导出时的旧观察点。转存结果和计算新的指标会引入两套状态。 |
| 3. 私有结构化路由与轮询 | 静态托管会暴露含参考答案的文件。推送机制增加连接重放和挂载处理。默认短轮询足以覆盖题目级进度。 |
| 4. 评测模块负责状态，宿主负责访问 | 在页面或插件层重写评测读取与聚合会使 Web 和静态报告逐渐分歧。 |

## Risks / Trade-offs

登记需要操作者一次性编辑宿主配置。此代价保留旧批次的原位使用及私有授权。真实批次较大，浏览避免访问数据库内容及快照哈希，列表缺少进度时由选中报告提供。旧文件损坏不阻塞其他登记项，错误按批次定位。

## Migration Plan

默认启动维持当前工作台功能，增加可进入的评测空态。以宿主配置登记原路径后重新打开工作台。移除登记只撤销 Web 可见性。回退到旧宿主时原批次继续由原 CLI 和静态报告访问。

## Open Questions

本阶段可按单所有者默认执行。跨用户共享、允许哪些人员持有实例所有者凭据或使用远程入口，由部署方另行决定。团队无需等待共享模式的决定即可验收本机版本。
