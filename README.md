# DSH 语义工作台

语义工作台将资产目录、资产审批和独立指标提案放在同一全页界面。可展开 DeepSeek Harness 原生会话，在会话里提交提案，并返回资产目录查看编辑和审批记录。

## 本地开发

使用 Node.js 24.9 或更高版本及 npm。在仓库根目录运行以下命令。

```sh
npm ci
npm run build
npm run dev
```

在浏览器打开终端输出的 `dsh web:` 地址，首次打开保留地址中的认证参数。在全新实例中确认预览版说明。如果出现登录引导，可以配置模型，也可以依次选择「添加 API Key」和「稍后配置」进入工作台。使用左侧的「资产目录」「资产审批」和「指标提案」切换业务页，右上角可展开或收起当前会话。原生新建会话、会话列表和设置位于左栏。

宿主默认监听 `127.0.0.1:3080`。用 `npm run dev -- --port 3081` 改用其他端口，或传入 `--port 0` 让系统分配端口。在运行终端按 `Ctrl+C` 停止宿主。修改插件后重新运行 `npm run build` 并重启。

默认启动全页工作台。用 `npm run dev -- --profile semantic-workbench-panel` 启动标准 DSH Web，从原生侧栏打开「语义工作台」面板审阅提案；两个入口共用同一份工作台样式，切换装配不需要重新构建。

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

## 提案与审阅

默认知识目录为本实例的 `<DSH_HOME>/knowledge`。设置 `SEMANTIC_CATALOG_ROOT` 可以指定其他目录，相对路径以仓库根目录为基准。用其他 DSH profile 装配 bundle 时，将 `semantic-workbench` 的 `config.catalogRoot` 设为知识目录的绝对路径。提案工具和工作台共用该目录。

升级自定义知识目录前，检查变更记录是否含旧宿主字段 `thread`、`tool_call_id` 或 `tool_item_index`。如有命中，请在备份副本上处理并校验。[离线迁移步骤](packages/semantic-core/schema/README.md#自定义知识目录升级)

在已配置模型的 DSH 会话中，请助手用 `submit_asset_creation` 提交完整的资产候选、提案理由和已有证据。候选引用的字段或指标应已在知识目录登记。提案保存当前 DSH 会话标识，工具返回待审变更 ID。

打开「资产审批」，选择待审条目，核对新增资产全文、理由和证据。点击「批准创建」或「拒绝提案」，可填写审阅意见，再确认决定。批准会发布资产并保存创建后像。两种结果均可从审批列表查询。若看到「批准待结算」，使用「继续批准」按原审阅记录续做。

已有资产使用 `submit_asset_update`。提交 `asset_id`、包含待改顶层维度的 `proposal`、`rationale` 和可选 `evidence`。数组按整个维度替换，`null` 移除可选维度。在「资产审批」核对更新前后的变化，按需展开提交时的基线、补丁和完整候选。当前资产有变化时，旧提案仍可拒绝，再展开原会话，请助手按最新目录提交。新提案可通过「刷新提案」读取。

在「资产目录」搜索并打开已有资产，使用「编辑资产」修改语义、列、粒度、分区、生命周期、上游和质量说明。保存失败时，诊断可定位到对应的表单控件。过期的编辑基线会收到冲突诊断，可重新读取资产后再保存。从「资产历史」可查看编辑人、说明、完整前后像及关联提案。若人工记录显示「待结算」，展开该记录并选择「继续保存」。

切换业务页签会保留当前选择和未保存的表单。浏览器刷新会恢复当前页签及选择，并重新读取目录内容。需要保留表单修改时，先保存再刷新。

独立指标使用 `submit_metric_proposal`。`operation: create` 提交完整的 `metric` 3.0 定义。`operation: update` 提交现有 `metric_id` 和只包含待修改顶层维度的 `proposal`，用 `null` 移除可选维度。两种操作都需要 `rationale`，也可附上 `evidence`。在「指标提案」中查看完整候选，更新还会显示提交时的指标基线和补丁。若批准时现有指标与基线不符，可以拒绝旧提案，再提交新的更新。批准会保存实际发布的完整快照。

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
