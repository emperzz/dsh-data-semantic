# DSH 语义工作台

语义工作台提供资产、字段、领域知识和独立指标目录。可展开 DeepSeek Harness 原生会话提交提案，再到「变更」审阅提案和回查历史。

## 本地开发

使用 Node.js 24.10 或更高版本及 npm。在仓库根目录运行以下命令。

```sh
npm ci
npm run build
npm run dev
```

在浏览器打开终端输出的 `dsh web:` 地址，首次打开保留地址中的认证参数。在全新实例中确认预览版说明。如果出现登录引导，可以配置模型，也可以依次选择「添加 API Key」和「稍后配置」进入工作台。DSH 左栏的「语义工作台」与「插件」「自动化任务」同组。右上角点「新建 Semantic」开始知识问答或维护。若未打开主会话时已在原生选择器选好模式，DSH 会优先将它用于下一空白会话，发送前可在输入框上方确认。用「展开会话」继续当前会话，已有 Standard 会话也可从对象详情点「询问助手」追加引用，再自行发送。窄屏用顶部「导航」打开原生侧栏。

宿主默认监听 `127.0.0.1:3080`。用 `npm run dev -- --port 3081` 改用其他端口，或传入 `--port 0` 让系统分配端口。在运行终端按 `Ctrl+C` 停止宿主。修改插件后重新运行 `npm run build` 并重启。

默认启动全页工作台，语义工作台是唯一的操作界面。

运行数据默认位于项目的 `.dsh/`，全页 profile 位于 `.dsh/profiles/semantic-workbench-fullpage/`，DSH 首次自动创建的默认工作区位于 `.dsh/deepseek-harness/default-workspace/`。可以用环境变量 `SEMANTIC_DSH_HOME` 指定专用目录，相对路径以仓库根目录为基准。验收时指定独立的空目录。

### 直接用 DSH 启动

用 DSH 原生 `--profile` 可以启动同一个全页工作台。完成依赖安装和构建后，在仓库根目录用 PowerShell 执行以下命令。首次使用 `npm run dev -- --dump-config` 准备 profile，最后一行调用项目锁定的 CLI。

```powershell
$env:DSH_HOME = Join-Path (Get-Location).Path '.dsh'
$env:SEMANTIC_DSH_HOME = $env:DSH_HOME
$env:SEMANTIC_CATALOG_ROOT = Join-Path $env:DSH_HOME 'knowledge'
npm run dev -- --dump-config
npx --no-install dsh --profile semantic-workbench-fullpage --patch ./scripts/dev.patch.yml
```

部署环境若已安装 DSH `0.2.2-rc.5`，可直接用 `dsh --profile semantic-workbench-fullpage --patch ./scripts/dev.patch.yml`。手动装配时，在 profile 的 `dsh.profile.bundles` 中依次列出 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app` 和 `dsh-semantic-fullpage`，并在该 profile 的 `cordis.patch.yml` 中配置 `semantic-workbench` 的绝对 `catalogRoot`。这样可直接运行 `dsh --profile semantic-workbench-fullpage`。

## SQLite 数据源

在「语义工作台 → 数据源」选择「单个文件」或「目录（递归发现）」，输入 DSH 所在机器上的本地绝对路径并保存。实例将配置保存在 `<DSH_HOME>/semantic-sqlite-source.json`。目录中的 SQLite 文件以相对路径显示，包括没有扩展名的数据库。新增文件后点击「重新扫描」。

选择目标数据库和表或视图，查看真实列名、声明类型、主键顺序及外键映射。在「只读 SQL」中运行一条 `SELECT`、`WITH` 或 `VALUES`，例如 `SELECT "Order #" FROM "Sales Data" LIMIT 10`。页面默认最多显示 100 行。服务还会限制结果体积（约 1 MiB）和执行时间（10 秒）。请使用读取期间保持稳定的数据库快照。若有非空 WAL 或回滚日志，先在工作台外准备一份已完成检查点和恢复的稳定快照。

原生 DSH 会话可用 `list_sqlite_databases` 发现库，再把返回的 `id` 作为 `database_id` 传给 `get_sqlite_schema` 或 `query_sqlite`。查询还需提供 `sql`，可用 `max_rows` 指定 1 至 500 行。

## BIRD Dev 离线评分

从仓库根目录运行。`--db-root` 指向直接包含 `<db_id>/<db_id>.sqlite` 的目录。数据库请使用稳定的只读快照。

```sh
node packages/semantic-eval/src/cli.ts prepare --dataset path/to/dev.json --out questions.json
node packages/semantic-eval/src/cli.ts databases --db-root path/to/dev_databases
```

`questions.json` 按原数据顺序逐项提供 `{ "question": "…" }`。此离线导出只含题干。操作者在答题之外从 `dev.json` 关联 `question_id`，从 `databases` 输出取得实际的 `database_id`。以下 `predictions.json` 示例中，题目 `0` 提交了最终 SQL，题目 `1` 弃答。省略题目会记录为缺失提交，输入中的题号必须来自本次数据集。

```json
{
  "0": { "database_id": "<databases 输出的 database_id>", "sql": "SELECT COUNT(*) FROM schools" },
  "1": { "abstain": true }
}
```

```sh
node packages/semantic-eval/src/cli.ts score --dataset path/to/dev.json --db-root path/to/dev_databases --predictions predictions.json --run bird-run
node packages/semantic-eval/src/cli.ts show --run bird-run --question-id 0
node packages/semantic-eval/src/cli.ts regrade --from bird-run --run bird-run-regraded
```

每次运行使用新目录。`predictions.json` 保存原始提交，私有的 `run.json` 保存评分版本、数据库映射和参考数据，`results.json` 保存逐题结果。重评读取旧运行保存的输入，并使用原路径上当前的 SQLite 快照。`status` 和 `stage` 标记故障发生在哪里，`ex: null` 表示该题没有可用的 EX。评分每题最多用 30 秒，每侧完整结果最多 100 万行和 32 MiB 的行键数据。超限时给出诊断。

### 离线查看、导出和重评 BIRD 批次

策略执行的 CLI 输入路径为 `runRoot/batches/<执行 ID>`，需同时保留所属的 `runRoot/batches/<批次 ID>`。工作台在「批次进度」中显示完整执行 ID。离线重评使用已保存的预测和批次绑定的快照，生成独立评分目录。批次含参考答案和答题证据，应保存在操作者的私有位置。

~~~powershell
$batch = 'D:\BirdRuns\managed\batches\<执行 ID>'
$eval = 'packages/semantic-eval/src/cli.ts'
node $eval show --run $batch --question-id 0
node $eval batch-dashboard --run $batch --out "$batch\dashboard.html"
Invoke-Item "$batch\dashboard.html"
node $eval regrade --from $batch --run "$batch\regraded"
~~~

Dashboard 是导出时点的本地只读页面。重新运行 `batch-dashboard` 可更新同一个 HTML 文件。可以按目标库、难度、判定或失败原因筛选，并展开题目查看 SQL、工具调用及尝试记录。报告含参考 SQL 和答题轨迹，请将批次目录和导出文件保存在操作者的私有位置。

### 在工作台浏览 BIRD 批次

使用实例所有者身份进入「语义工作台 → 评测 → 查看结果」。「评测批次」默认选中「整轮」。用「评测轮次」选择历史轮次或可核实的全量固定批次。自动选择优先打开最近有完整可读成绩的一轮。首轮尚未判完时也能查看分配和冻结题号。选定轮次或在轮内下钻后，刷新保留该轮。要跟随最新结果，改选「自动选择」。

1. 核对轮次短号、首批时间、题数和模型。整轮和批次先看「同题差异」。在「对照策略」选 B 相对 A（默认）、C 相对 A 或 C 相对 B。核查逐题提示的影响时，选 C 相对 B，并核对两侧模型、镜像和原生说明版本。例如 A 答对 5/8，B 答对 2/4，其中可比四题 A 对 1 题、B 对 2 题，B 相对 A 净增 1 题、25 个百分点。在「配对口径」切换当前 EX 和原版 BIRD EX。下方各策略正式成绩始终使用当前 EX。
2. 展开「每净新增一道正确题的额外 token」核算同一批可比题的总用量差，负值表示节约。展开「双方均正确的配对成本」可核对双对题的逐项样本。各策略卡另有「每题平均与累计用量」，包含重试。B 和 C 各自按可读报告中的全部分配题统计实际查阅。显示「—」表示缺少可用分母或记录。
3. 在「批次覆盖与效果」进入本批总览、单策略或同题对照。也可先按差异和不可比原因筛选，再展开对应题号。即使在批次内切换了对照策略或配对口径，点「返回整轮结果」仍恢复原来的整轮对照、口径、筛选和适用的展开题目。缺少策略时，可[安排整轮策略](#安排整轮策略)或点「定位缺少 B 的批次」按[单批步骤](#从工作台运行和重评-bird-批次)手动准备并启动。浏览、切换和刷新均不启动作业。

也可直接用「评测批次」选择一批，查看同一题单上各策略的进度和成绩。

- 策略卡列出各自的成绩和可用成本。进入任一策略的逐题结果可按库、难度、判定和失败原因筛选。展开题号查看 SQL、用量和尝试。切换策略可核对同一道题。
- 切换当前 EX 与原版 BIRD EX 时，配对分类和逐题判定跟随所选口径。若原版比较已完成、后续列映射失败，仍可查看原版判定。
- 以默认对照为例，点「仅 B 对」「仅 A 对」「双方都对」「双方都错」或不可比原因查看相应题目。返回总览后选择仍包含该题的分类，可以接着查看。
- 展开配对题目可看两侧判定和说明查阅证据。「打开原生会话」可查看对应尝试的对话和轨迹。关闭会话后可继续查看原题，点「返回批次总览」回到本批。页面自动刷新，也可点「刷新评测」。

#### 从同题差异定位改善和退化

1. 在整轮或批次打开「分组分析」，选择目标库、难度、题目提示（evidence）、指定策略的失败原因或原生说明查阅情况。选择「有题目提示」或「无题目提示」可核查组内的同题变化。展开 C 的详情查看本题提示，模型实际收到的消息可在原生会话中核查。没有可读摘要时可先查看覆盖缺口。
2. 点组名或改善、退化、不可比的非零题数，展开题号核对 SQL、说明与尝试。用「分组成本」切换指标，展开「双方均正确的配对成本」核对样本和用量。
3. 从整轮点「本批对照」进入同组，再点「返回整轮结果」恢复原组。点「返回分组」查看各组，选择「不分组」退出。详见[分组口径](openspec/specs/bird-web-evaluation/spec.md#requirement-analyze-matched-bird-results-by-group)。

临时读取失败时，页面会标记上次数据已过时。执行记录损坏时，整轮排除该批次受影响的策略。若提示无法核验冻结题单，整轮排除该批两侧的成绩，请从备份恢复原题单再刷新。已使用冻结批次的 A/B 运行目录首次由新版打开时会扩展执行关联表允许的策略，保留既有题单和成绩。升级前请[备份运行目录](#离线重评与备份)，回退时使用配套的旧版备份。更早的不兼容目录不自动升级或清空。请为不兼容的实例另选空目录。现用登记文件可以保留空的 `legacyBatches` 数组。

合成样例与截图见[同题结论与来源切换](openspec/changes/archive/2026-12-13-highlight-bird-matched-results/verification.md)、[批次策略总览](openspec/changes/archive/2026-12-12-show-bird-batch-strategy-overview/verification.md)、[整轮总览](openspec/changes/archive/2026-12-13-show-bird-round-strategy-overview/verification.md)和[分组分析验收记录](openspec/changes/archive/2026-12-13-analyze-bird-strategy-groups/verification.md)。阶段范围见 [BIRD Web 评测路线图](docs/bird-web-evaluation-roadmap.md)。

### 从工作台运行和重评 BIRD 批次

先在 DSH 的模型设置中配置模型。用实例所有者身份打开「语义工作台 → 评测 → 评测设置」，填写题集文件与候选数据库目录的宿主绝对路径，选择 DSH 模型并保存。保存显示题数与库数后，点击「去运行模型」。默认登记文件位于实例的 `<DSH_HOME>/semantic-evaluation.json`，运行目录默认为 `<DSH_HOME>/semantic-eval`。

从仓库根目录构建答题镜像。需要 Docker 26.0 或更新版本的 CLI 和 Linux 容器引擎，用于挂载[命名卷子路径](https://docs.docker.com/engine/storage/volumes/#mount-a-volume-subdirectory)。Windows 可使用 Docker Desktop 的 Linux 容器模式。

~~~powershell
docker build -t dsh-semantic-eval-bird:0.2.2-rc.5-native-v1 -f packages/semantic-eval/headless/Dockerfile .
~~~

评测运行目录使用操作者私有的本地磁盘，宿主重启后继续使用原目录。每个已发布的候选库内容版本占用一套 11 个 SQLite 文件，位于 `snapshots/<版本 ID>/databases/`。同一版本的管理批次共用这套文件，更新源库后创建的批次会引用新版本。

如需单独指定运行目录，在宿主 JSON 登记文件中设置绝对路径。例如 `{"version":1,"runRoot":"D:/BirdRuns/managed"}`。启动前设置 `SEMANTIC_EVAL_CONFIG` 为登记文件的绝对路径。自行装配时使用插件配置 `evaluationConfigFile`。数据集与模型仍可在「评测设置」登记。

进入「运行模型」，选好数据集和模型后，用以下任一方式生成批次。生成只冻结有序题单、判分输入和候选库快照，可以先生成多批，暂不选择策略。

- **按轮次抽样**　保存每批题数，点「预检下一批」核对预计抽取数与可分配数，再点「确认生成批次」。本批冻结后可手动生成下一批，每轮只分配每道题一次，末批按余量取题。分配完毕后再次确认才开启新轮，原轮仍可继续答题。
- **新建固定批次**　按顺序输入题号，用逗号或换行分隔。点「预检」核对题数和候选库数，再点「创建批次」。预检有效期为 10 分钟。

批次显示「题单已冻结」后，选择「策略 A · 基础工具」「策略 B · 可读原生说明」或「策略 C · 原生说明 + 题目提示」。A 可直接「确认创建 A」。B 和 C 先核对各自的说明预检，再确认创建。任一策略都可以单独运行。执行显示「待启动」后，点「启动模型答题」并确认。选择策略和准备执行均不会发起模型答题请求。

C 使用与 B 相同的系统指令和工具，首条用户消息按 Question、Evidence 两段提供原题与该题冻结的提示原文。提示为空或全空白时只发原题。可在已跑过 A 或 B 的批次直接补跑 C。

通过「评测批次」和「评测执行」选择要控制的运行。每批每种策略创建一次。暂停在当前题结束后生效，宿主重启后可显式继续。已保存预测的题只补评分。若答题在保存预测前中断，继续时可能再次请求模型。批次准备失败时，可在修复配置或磁盘问题后「重新准备批次」。

提交操作后若未收到确认，请核对页面提示的动作、批次、策略和执行。回到对应页面并选回原对象后，点「重试上次提交」可用同一请求查询或完成原操作。

「本轮进度」分别显示已分配题数和 A、B、C 各自的已判分题数。「查看结果」的[整轮总览](#在工作台浏览-bird-批次)并列显示各策略。「离线重评」一次显示一个策略的独立结果，存在多个来源时用「整轮报告来源」切换。往返同轮总览保留已选来源，从单策略逐题页进入则查看该策略。同一轮中每批只取对应执行最近成功的一份重评，未重评的题不计入准确率。

#### 安排整轮策略

1. 在「查看结果」选择「整轮」，核对轮次短号、首批时间、题数和模型。点「安排整轮策略」勾选一个或多个策略，或点「补齐 B」预选 B。也可以在「运行模型」的本轮或历史轮次进度点「安排本轮策略」。
2. 点「预检执行计划」。只核对这一轮已有的冻结批次，未分配题需另行抽样。检查每项的当前 EX、跳过或受阻原因、待答与补评分数，以及 B、C 的说明版本和覆盖。预检不会发出答题请求。
3. 需要继续暂停、中断或可重试的执行时，逐项勾选。未发布的失败准备需明确选择重新准备。核对预计新增答题数，点「确认启动计划」。预检过期或目标发生变化时重新预检。回执不确定时，在原轮次点「重试原计划请求」。只要宿主仍能读取控制库，后台执行进程离线时也可查回已受理计划的原回执。新的计划须待后台恢复后才能受理。
4. 在同一轮查看计划进度和各批次状态。关闭页面后宿主继续按队列处理。点「暂停此计划」可停止尚未开始的答题，活动题在题间暂停。重启宿主后需重新预检并明确选择继续，或在单批入口继续。已保存的预测只补评分，未保存预测的中断题可能再次请求模型。展开「历史执行计划」查看之前的作业状态。

例如 A 已判完 1,534 题、B 已完成前三批共 600 题，余下五批都已冻结且 B 尚未创建。只选 B，预检应显示待答 934 题。若资料受阻，先核对[原生说明](#在已有批次对照原生说明)。

[整轮计划验收记录](openspec/changes/archive/2026-12-13-schedule-bird-round-strategies/verification.md)包含桌面与窄屏截图、受理范围和中断恢复结果。

#### 在已有批次对照原生说明

1. 在已登记的候选库目录中保留 `<db_id>/database_description/<table>.csv`，确认 SQLite 文件仍与批次相同。上面的镜像支持 A、B 和 C。续跑需保留执行绑定的镜像。
2. 在「运行模型」或「查看结果」选中批次，选择 B 或 C，核对有效覆盖、导入诊断和运行条件。有有效说明时可确认创建所选策略。预检过期或源文件有变化时重新预检。
3. 显式启动所选执行。模型可按需调用 `read_database_description`，也可以直接查询。没有有效说明时不能创建 B 或 C。宿主不会自动改跑 A。
4. 在同一批次再创建并启动另一策略。回到[查看结果](#在工作台浏览-bird-批次)，通过「同题差异」核查说明原文、来源和分页。「双方均正确的配对成本」逐项列出两侧均有记录的题数和用量。

宿主将资料单独保存到 `runRoot/descriptions/<版本 ID>/`。Docker Linux 引擎须能只读挂载其中的 `material.json`。原始 CSV 不进容器。已绑定版本损坏时从备份恢复该版本。修改源文件后，尚未创建的 B 或 C 执行可预检并使用新版本。

#### 离线重评与备份

进入「离线重评」，选择批次与评测执行。核对操作对象后点击「发起离线重评」，用受理时已保存的预测和绑定快照生成独立结果。正式判分和原始预测保持不变。CLI 路径及命令见[离线查看、导出和重评 BIRD 批次](#离线查看导出和重评-bird-批次)。

备份评测时先停止宿主，再备份登记文件及整个 `runRoot`。其中 `batches/` 分别保存批次题单、执行及逐题记录，`snapshots/` 保存共享清单及数据库，`descriptions/` 保存 B、C 的冻结资料，`regrades/` 保存独立重评，`control.sqlite` 保存每批题数、轮次和题目归属、执行关联与判分进度、作业与回执。SQLite 发现 ID 绑定规范路径，恢复时使用原来的绝对路径。

执行目录内的 `predictions/<题号>.json` 保存新预测的发布凭据。恢复时须连同 `questions/` 和控制库一起保留。若原预测或评分缺失、来源不一致，请先恢复对应执行的原始记录，再刷新并明确继续。删除凭据或只用早期单题目录覆盖现有文件会丢失恢复依据。

答题容器使用独立的 DSH home、工作区和只读候选库。首次答题时，宿主把批次绑定的快照发布到当前 Docker 引擎的本地卷，准备时间随快照大小和存储速度变化。同版本的后续题目与批次复用该卷。离线评分和备份使用宿主快照。Docker 卷被清理后，下次答题会从原宿主快照重新发布。宿主使用 DSH 模型设置解析每次调用的上限与其他控制。凭据保存在宿主。逐题的 `answer.json` 记录会话、隔离检查、成功查询引用与评分 ID，`score/` 保存离线评分。达到输出上限时保留 `max-tokens` 诊断，可从原批次继续。

要用真实 DSH、Chrome 和本地合成端点验收，先构建工作台和答题镜像，再运行以下命令。测试使用临时评测目录。需要保留桌面与窄屏截图时，将对应环境变量设为本次验收的独立输出目录。同题首屏用 `SEMANTIC_SUMMARY_EVIDENCE_DIR`，执行计划用 `SEMANTIC_PLAN_EVIDENCE_DIR`，分组分析用 `SEMANTIC_GROUP_EVIDENCE_DIR`，题目提示对照用 `SEMANTIC_C_EVIDENCE_DIR`。

~~~powershell
npm run build
$env:SEMANTIC_BROWSER_CHANNEL = 'chrome'
$env:BIRD_TEST_CONTAINER = '1'
node --test tests/bird-evaluation.browser.mjs
Remove-Item Env:BIRD_TEST_CONTAINER
Remove-Item Env:SEMANTIC_BROWSER_CHANNEL
~~~

## 提案与审阅

默认知识目录为本实例的 `<DSH_HOME>/knowledge`。设置 `SEMANTIC_CATALOG_ROOT` 可以指定其他目录，相对路径以仓库根目录为基准。用其他 DSH profile 装配 bundle 时，将 `semantic-workbench` 的 `config.catalogRoot` 设为知识目录的绝对路径。提案工具和工作台共用该目录。

升级自定义知识目录前，检查变更记录是否含旧宿主字段 `thread`、`tool_call_id` 或 `tool_item_index`。如有命中，请在备份副本上处理并校验。[离线迁移步骤](packages/semantic-core/schema/README.md#自定义知识目录升级)

在已配置模型的 DSH 会话中，请助手用 `submit_asset_creation` 提交完整的资产候选、提案理由和已有证据。候选引用的字段或指标应已在知识目录登记。提案保存当前 DSH 会话标识，工具返回待审变更 ID。

打开「变更」，按文档类型和记录状态筛选，选择待审条目核对新增资产全文、理由和证据。点击「批准创建」或「拒绝提案」，可填写审阅意见，再确认决定。批准会发布资产并保存创建后像。两种结果均可从变更列表查询。若看到「批准待结算」，使用「继续批准」按原审阅记录续做。

已有资产使用 `submit_asset_update`。提交 `asset_id`、包含待改顶层维度的 `proposal`、`rationale` 和可选 `evidence`。数组按整个维度替换，`null` 移除可选维度。只改指定列属性时，提交完整的 `proposal.columns` 和 `column_patch`，逐项给出 `name`、`property`、`before` 和 `after`。列属性缺省用 `null`，列新增、删除或重排使用普通补丁。

在「变更」打开资产更新提案，核对原提案、证据、候选差异和服务端预检。可以编辑候选后批准，或填写原因撤回。遇到普通基线变化或定向列冲突时，选择「替代提案」从实时资产编辑，关联记录会保留在变更历史。也可从「打开来源会话」让助手提交替代，提供 `replaces` 和可重试的 `request_id`，或用 `withdraw_asset_update` 撤回。预检过期时使用「重新预检」，如果定向编辑的资产已变化，可放弃旧候选修改并重新编辑。

在「资产目录」搜索并打开已有资产，使用「编辑资产」修改语义、列、粒度、分区、生命周期、上游和质量说明。保存失败时，诊断可定位到对应的表单控件。过期的编辑基线会收到冲突诊断，可重新读取资产后再保存。从「资产历史」可查看编辑人、说明、完整前后像及关联提案。若人工记录显示「待结算」，展开该记录并选择「继续保存」。

切换业务页签或 DSH 面板会保留当前选择和未保存的表单。浏览器刷新会恢复当前业务页及选择，并重新读取目录内容。需要保留表单修改时，先保存再刷新。

独立指标使用 `submit_metric_proposal`。`operation: create` 提交完整的 `metric` 3.0 定义。`operation: update` 提交现有 `metric_id` 和只包含待修改顶层维度的 `proposal`，用 `null` 移除可选维度。两种操作都需要 `rationale`，也可附上 `evidence`。在「变更」将文档类型设为「指标」即可查看完整候选，更新还会显示提交时的指标基线和补丁。若批准时现有指标与基线不符，可以拒绝旧提案，再提交新的更新。批准会保存实际发布的完整快照。

字段与领域卡分别使用 `submit_field_proposal` 和 `submit_domain_proposal`。创建时提供完整的 `field` 或 `domain`，更新时提供 `field_id` 或 `domain_id` 及顶层补丁 `proposal`。从「变更」按文档类型打开对应记录，可以核对候选、证据和来源会话，再做出审批决定。

在同一个 DSH 会话中可用 `submit_proposal_batch` 提交一组独立的创建或更新，提供稳定的 `batch_key` 与每项的 `key`。从「变更 → 批量提案」看逐项结果、打开变更详情或重试可恢复的失败。原样重试沿用已受理记录。修改条目内容时使用新的批次键。

所有者可在「变更 → 自动审批设置」勾选或取消「启用自动审批」，保存即生效。待结算条目可从原变更详情继续批准。

从字段、领域知识或指标目录可直接新建对象，也可从既有对象的详情打开编辑。保存前可以校验表单，保存后可以从详情回查人工操作及提案。中断后，从「变更」打开原记录继续批准或继续保存。

所有者可从资产、字段、领域卡或指标详情发起删除。填写理由并确认前，预览会列出阻断对象和字段路径。资产详情还可发起改名，填写数据库和表名后检查目标。在「变更」可查看删除前像或改名前后像。操作中断时，打开待结算记录并选择「继续结算」。

如果 DSH 异常退出且重试提示知识目录已被锁定（`The catalog is already locked for writing`），先停掉使用该目录的写入进程。确认 `<知识目录>/.write-lock` 是异常退出留下的空锁目录后，移除该锁目录，重启 DSH，再按记录继续批准或继续保存。

## 知识契约校验

在仓库根目录运行。

```sh
npm run validate:schema
npm run validate:catalog -- "./path/to/catalog"
```

第一条命令编译五类文档契约，核对资产与字段模型清单，并验证合成正反例。第二条命令接受绝对路径或相对于当前目录的路径，直接指向存放 `assets/`、`fields/`、`metrics/`、`domain/`、`changes/` 的目录。各子目录可省略，已存在的空目录校验成功。路径无法读取或出现校验诊断时，命令以状态码 1 退出。两条命令可以独立于 DSH 运行，目录校验只读。

工作区内可从 `dsh-semantic-core` 导入 `loadSchemaBundle`、`loadKnowledgeModels`、`validateCandidate` 和 `validateCatalog`。资源版本和示例见[知识契约说明](packages/semantic-core/schema/README.md)。

## 验证

```sh
npm run dev -- --version
npm run dev -- --dump-config
npm run typecheck
npm run build
npm test
npx playwright install chromium
npm run test:browser
npm run validate:styles
```

`--version` 应输出 `0.2.2-rc.5`。配置输出应包含 `id: semantic-workbench`、`name: dsh-semantic-fullpage` 和 `config.catalogRoot`。`npm test` 验证默认 profile 装配、端口冲突、停止重启及工具和接口生命周期。浏览器测试使用锁版 DSH、临时运行目录与本地合成模型响应，覆盖默认启动、原生侧栏、资产和指标会话提案、表单编辑、审批与冲突、刷新和重启。若使用本机已安装的 Chrome，可设置 `SEMANTIC_BROWSER_CHANNEL=chrome` 后直接运行 `npm run test:browser`。
