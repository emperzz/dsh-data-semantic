# DSH 语义工作台

语义工作台提供资产、字段、领域知识和独立指标目录。可展开 DeepSeek Harness 原生会话提交提案，再到「变更」审阅提案和回查历史。

## 本地开发

使用 Node.js 24.10 或更高版本及 npm。在仓库根目录运行以下命令。

```sh
npm ci
npm run build
npm run dev
```

在浏览器打开终端输出的 `dsh web:` 地址，首次打开保留地址中的认证参数。在全新实例中确认预览版说明。如果出现登录引导，可以配置模型，也可以依次选择「添加 API Key」和「稍后配置」进入工作台。DSH 左栏的「语义工作台」与「插件」「自动化任务」同组。右上角可展开或收起当前会话。窄屏用顶部「导航」打开原生侧栏。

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

`questions.json` 按原数据顺序逐项提供 `{ "question": "…" }`。答题输入只用对应的题干。操作者在答题之外从 `dev.json` 关联 `question_id`，从 `databases` 输出取得实际的 `database_id`。以下 `predictions.json` 示例中，题目 `0` 提交了最终 SQL，题目 `1` 弃答。省略题目会记录为缺失提交，输入中的题号必须来自本次数据集。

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

### 用受限 DSH headless 答一道题

从仓库根目录构建答题镜像。需要本机 Docker Linux 容器引擎。Windows 可使用 Docker Desktop 的 Linux 容器模式。

```powershell
docker build -t dsh-semantic-eval-bird:0.2.2-rc.5-v4 -f packages/semantic-eval/headless/Dockerfile .
```

以下示例使用本地 BIRD Dev 和已配置的 MiniMax 中国区 API key。按需替换数据路径、题号和模型。`--model-url` 填服务完整的流式消息接口，`--model-protocol` 选择 `anthropic` 或 `openai`（Chat Completions）。凭据通过操作者进程的 `BIRD_MODEL_API_KEY` 环境变量提供，也可由该进程用 `--credentials-file` 和 `--credential-ref` 读取现有 DSH 凭据引用。

```powershell
$bird = 'D:\GitRepo\bird\dev\dev_20240627'
$run = Join-Path $env:TEMP ('bird-headless-' + [guid]::NewGuid())
node packages/semantic-eval/src/cli.ts answer --dataset "$bird\dev.json" --db-root "$bird\dev_databases\dev_databases" --question-id 0 --run $run --model-protocol anthropic --model MiniMax-M3.1-Flash --model-url https://api.minimaxi.com/anthropic/v1/messages --credentials-file "$env:USERPROFILE\.dsh\.credentials.yaml" --credential-ref MINIMAX_CN_API_KEY
node packages/semantic-eval/src/cli.ts show --run "$run\score" --question-id 0
node packages/semantic-eval/src/cli.ts regrade --from "$run\score" --run "$run\regraded"
```

每次使用一个新的私有运行目录，并为全部 11 个 SQLite 快照保留磁盘空间。答题容器仅使用独立工作区、独立 DSH home、只读 SQLite 快照和模型转发通道。`answer.json` 保存会话状态、隔离和工具核验、最终文本、提交及 ID 对照。`score/` 沿用离线评分记录。正常答错和无效提交都提供可查询的评分。宿主或模型故障以退出码 1 报告，故障证据在运行目录内。为了保留重评能力，请保留 `snapshot/`。

运行真实容器与合成模型的确定性回归时，先构建同一镜像，再执行下面的命令。

```powershell
$env:BIRD_TEST_CONTAINER = '1'
node --test tests/semantic-eval-headless.test.mjs
Remove-Item Env:BIRD_TEST_CONTAINER
```

### 运行 BIRD 批次并查看 Dashboard

先按单题说明准备答题镜像和模型凭据。下面的 PowerShell 示例固定使用题号 `0,195`，第一次运行只处理一题，第二次用原批次继续。

```powershell
$bird = 'D:\GitRepo\bird\dev\dev_20240627'
$batch = Join-Path $env:TEMP ('bird-batch-' + [guid]::NewGuid())
$eval = 'packages/semantic-eval/src/cli.ts'
$credentials = "$env:USERPROFILE\.dsh\.credentials.yaml"
node $eval batch-create --dataset "$bird\dev.json" --db-root "$bird\dev_databases\dev_databases" --questions 0,195 --run $batch --model-protocol anthropic --model MiniMax-M3.1-Flash --model-url https://api.minimaxi.com/anthropic/v1/messages
node $eval batch-run --run $batch --limit 1 --credentials-file $credentials --credential-ref MINIMAX_CN_API_KEY
node $eval batch-run --run $batch --credentials-file $credentials --credential-ref MINIMAX_CN_API_KEY
node $eval batch-dashboard --run $batch --out "$batch\dashboard.html"
Invoke-Item "$batch\dashboard.html"
node $eval show --run $batch --question-id 0
node $eval regrade --from $batch --run "$batch\regraded"
```

按逗号顺序处理题号。创建时使用新目录并复制一次 11 库，保留 `batch.json` 和 `snapshot/` 以便续跑及重评。SQLite 发现 ID 绑定快照路径，请在原位置续跑。如果初始化在发布 `batch.json` 前中断，使用一个新的输出目录重新创建。

`batch-run` 跳过已有完整评分的题目，并优先为已保存预测补评分。模型和宿主故障写入逐题尝试，执行继续处理其余题目，并以退出码 1 提醒操作者。再次运行会重试尚未发布评分的失败题。离线重评读取所有已保存预测，包括尚未完成原评分的预测，并生成新的评分目录。

Dashboard 是导出时点的本地只读页面。重新运行 `batch-dashboard` 可更新同一个 HTML 文件。可以按目标库、难度、判定或失败原因筛选，并展开题目查看 SQL、工具调用及尝试记录。报告含参考 SQL 和答题轨迹，请将批次目录和导出文件保存在操作者的私有位置。

### 在工作台浏览 BIRD 批次

在宿主上创建一个 JSON 登记文件。将示例中的路径改成 CLI 批次的原始规范绝对路径，即含有 [批次计划](#运行-bird-批次并查看-dashboard) 的目录。用唯一的 `legacy-` ID 登记每个批次，后缀使用小写英文字母、数字和连字符。

```json
{
  "version": 1,
  "legacyBatches": [
    { "id": "legacy-dev-baseline", "label": "Dev 基线", "path": "D:/BirdRuns/dev-baseline" }
  ]
}
```

从仓库根目录设置登记文件的绝对路径并启动宿主。自行装配 DSH profile 时，在 `semantic-workbench` 插件配置中设置 `evaluationConfigFile`。修改登记后重载实例。

```powershell
$env:SEMANTIC_EVAL_CONFIG = 'D:\BirdRuns\evaluation.json'
npm run dev
```

用实例所有者身份打开「语义工作台 → 评测」，选择批次，通过「刷新评测」读取最新结果，也可以保持该页打开等待自动刷新。将登记文件、批次和 DSH 启动地址保存在操作者的私有位置。规格和验收入口见 [BIRD Web 评测路线图](docs/bird-web-evaluation-roadmap.md#开发顺序)。

### 从工作台运行和重评 BIRD 批次

用实例所有者身份打开「语义工作台 → 评测 → 评测设置」。填写题集文件与候选数据库目录的宿主绝对路径，选择模型并保存。内置 MiniMax 中国区模型使用 `MINIMAX_CN_API_KEY` 凭据引用，优先读取实例的 `.credentials.yaml`，也可使用用户默认 DSH 目录下的凭据文件。保存显示题数与库数后，点击「去运行模型」。默认登记文件位于实例的 `<DSH_HOME>/semantic-evaluation.json`，运行目录默认为 `<DSH_HOME>/semantic-eval`。

先按[单题评测](#用受限-dsh-headless-答一道题)在宿主准备锁版答题镜像。评测运行目录使用操作者私有的本地磁盘，宿主重启后继续使用原目录。每个已发布的候选库内容版本占用一套 11 个 SQLite 文件，位于 `snapshots/<版本 ID>/databases/`。同一版本的管理批次共用这套文件，更新源库后创建的批次会引用新版本。

需要登记其他模型或 CLI 批次时，可使用显式宿主登记文件。评测设置会保留该文件里的已有登记及运行目录。以下是宿主登记示例。

~~~json
{
  "version": 1,
  "legacyBatches": [],
  "runRoot": "D:/BirdRuns/workbench",
  "datasets": [
    {
      "id": "bird-dev", "label": "BIRD Dev",
      "datasetFile": "D:/GitRepo/bird/dev/dev_20240627/dev.json",
      "dbRoot": "D:/GitRepo/bird/dev/dev_20240627/dev_databases/dev_databases"
    }
  ],
  "models": [
    {
      "id": "minimax", "label": "MiniMax M3.1 Flash",
      "protocol": "anthropic", "name": "MiniMax-M3.1-Flash",
      "endpoint": "https://api.minimaxi.com/anthropic/v1/messages",
      "credential": { "kind": "env", "variable": "BIRD_MODEL_API_KEY" }
    }
  ]
}
~~~

在宿主启动环境中设置示例所选的凭据变量。也可以将 `credential` 写为 `{"kind":"dsh-ref","file":"C:/path/to/.credentials.yaml","ref":"MINIMAX_CN_API_KEY"}`，使用现有 DSH 凭据文件中的指定引用。`endpoint` 填写完整 HTTPS 流式接口。按[浏览 BIRD 批次](#在工作台浏览-bird-批次)一节的方式启动 DSH。

进入「运行模型」，选择数据集与模型。在「按轮次抽样」保存每批题数，选择「预检下一批」查看预计抽取数和本轮可分配数，再选择「确认抽样运行」。确认后宿主准备批次、发布或复用候选库快照，并开始答题。页面显示本轮和本批已评测数。每轮只分配每道题一次，最后一批按余量取题。整轮判分完成后，再次确认才会开启新轮。

也可以在「新建固定批次」输入用逗号或换行分隔的有序题号。预检显示题数和候选库数，有效期 10 分钟。批次显示「待启动」后，选择「启动模型答题」并确认。暂停在当前题结束后生效。宿主重启后可找回原批次并显式继续。已保存预测的题会优先补评，未保存预测的题可能再次请求模型。

进入「离线重评」可使用当次受理时已保存的预测及批次绑定的快照，查看独立结果。该操作可用于管理批次及已登记的 CLI 批次。[批次 CLI 命令](#运行-bird-批次并查看-dashboard)也能读取工作台管理批次，`--run` 或 `--from` 指向 `runRoot/batches/<批次 ID>`。

备份评测时，先停止宿主和对这些批次进行写入的 CLI，再备份登记文件及整个 `runRoot`。其中 `batches/` 保存批次与逐题记录，`snapshots/` 保存共享清单及数据库，`regrades/` 保存独立重评，`control.sqlite` 保存每批题数、轮次和题目归属、作业与回执。SQLite 发现 ID 绑定规范路径，恢复时使用原来的绝对路径。单独登记的历史 CLI 批次需备份各自的原始目录，包括自带的 `snapshot/`。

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
```

`--version` 应输出 `0.2.2-rc.5`。配置输出应包含 `id: semantic-workbench`、`name: dsh-semantic-fullpage` 和 `config.catalogRoot`。`npm test` 验证默认 profile 装配、端口冲突、停止重启及工具和接口生命周期。浏览器测试使用锁版 DSH、临时运行目录与本地合成模型响应，覆盖默认启动、原生侧栏、资产和指标会话提案、表单编辑、审批与冲突、刷新和重启。若使用本机已安装的 Chrome，可设置 `SEMANTIC_BROWSER_CHANNEL=chrome` 后直接运行 `npm run test:browser`。
