# Semantic 跨电脑续测手册

[主交接包](../handoff/semantic-lab-20261218.zip) · [SHA-256 校验值](../handoff/SHA256SUMS.txt) · [验收者手册](semantic-lab/ACCEPTANCE.md) · [实验记录模板](semantic-lab/RESULT-TEMPLATE.md)

**当前进度**　2026-12-18 暂停在学校库纠错提交前。金融库已完成首轮纠错并独立保存在实验副本中。下一步先恢复学校库的原会话，核实发布，再把两库的实际结果合并用于 BIRD 同题复测。

这份手册面向实验操作者和接手的 Codex。**不要把本手册或 `review` 目录发给被测 Semantic Agent。** 维护任务使用实验实例生成的提示。BIRD 答题任务由脚本按题组装消息。

## 先从 Git 取得完整交接包

在项目根目录找到 `handoff/semantic-lab-20261218.zip` 和 `handoff/SHA256SUMS.txt`。主包包含下文需要的源码、交接脚本、知识、会话、数据说明、参考对照及验收材料。将 ZIP 和校验文件复制到第 3 节示例的 `D:\Transfer`，或者直接在仓库的 `handoff` 目录做校验后解压到仓库之外的短路径。若电脑上已有正在使用的实验目录，先读第 4 节，不要覆盖。

**只用 Git 续测**时，自行下载 BIRD 数据库。可先做恢复与离线验证，需要 Docker 答题时选择第 7 节路径 B。与 ZIP 分开的 321 MB 原版镜像只在原电脑另存，未提交到 Git。若也转移了该镜像，可选择路径 A。仓库源码可能继续演进，复现这次实验请在 ZIP 解压出的 `project` 下运行，仓库根目录没有这些交接脚本。

## 1. 按目标选择入口

| 当前目标 | 从哪里开始 | 会用到 MiniMax 额度吗 |
| --- | --- | --- |
| 只了解已完成的工作 | 解压后打开 `review/index.html`，可展开四段会话的工具调用和回执 | 不会。无需安装依赖 |
| 新电脑首次准备 | 完成第 3 节。已准备过则先按第 4 节辨认已有实例 | 不会 |
| 继续学校库盲测 | 第 4 节，恢复 `school` 的原会话 | 发送续跑提示后会 |
| 验收纠错效果 | 第 5 节和 `review/ACCEPTANCE.md`，另存 `review/RESULT-TEMPLATE.md` 填写本轮结果 | 不会 |
| 重现历史准确率 | 第 6 节。只执行已保存的 36 份预测 | 不会 |
| 使用更新后的知识和 v2 答题 | 第 7 节，先 freeze 和 smoke，再按额度选择 run | 只有 run 会向模型发起答题请求 |
| 比较不同维护方案 | 第 8 节，每个方案使用新实例 | 发送新任务后会 |
| 运行停了、机器变了或想交接给 Codex | 第 9 至 11 节 | 先检查现有文件，无需模型 |

**额度安排。** 上次因 MiniMax 五小时额度接近耗尽而人工暂停。没有设置自动续跑。额度恢复前可完成安装、恢复、回看、旧成绩核验。若额度只够一组新答题，建议优先做“更新知识 + v2”，保留每题回执，后续再把知识与提示词的影响拆开。

## 2. 交接时的状态

项目源码取自 `4944d971de3afe5d3f66174d0f9d968baf2daf74`，DSH 锁定 `0.2.2-rc.5`。交接包在该版本之外附带实验脚本。`project` 是可安装源码快照，不含原 Git 历史。只执行包内命令无需连接原电脑或 Git 远端。只拉取项目仓库无法得到这批知识、会话与评测文件。

| 内容 | california_schools | financial |
| --- | ---: | ---: |
| 资产 / 物理列 | 3 / 89 | 8 / 55 |
| 语义字段 / 指标 / 领域卡 | 65 / 6 / 4 | 44 / 33 / 3 |
| 首次建库已应用变更 | 9 | 44 |
| 自主纠错时执行的 SQLite 查询 | 25 次，全部成功 | 30 次，28 次成功 |
| 纠错中已读完整字段定义 | 65 / 65 | 40 / 44 |
| 纠错候选预检通过 / 已应用 | 10 / 0，人工暂停 | 9 / 9，已回查 |

### 2.1 知识目录

- `data/baseline` 为原电脑正式目录的完整副本。225 个文件逐一比对过，包含 166 个知识对象、53 条变更、5 份批次记录、1 份自动审批策略。
- `data/financial-after` 为金融库纠错完成后的**双库完整副本**。235 个文件，知识对象总数仍为 166，变更增至 62，批次记录增至 6。金融库修改 2 个资产、4 个字段、1 个指标、2 张领域卡。学校库内容未改。
- `assets` 记录表和物理列，`fields` 存放可复用语义字段，`metrics` 保存计算定义，`domain` 为领域卡。`changes` 与 `.proposal-batches` 保留审批和批次记录。原有 `.auto-review.json` 随副本保留。运行前知道该策略会在实验实例自动应用符合条件的提案。
- 原电脑正式目录未受到这两次纠错实验影响。新电脑上的实验均在 `instances` 内运行。保留 `data` 原样，以便重新建组、检查哈希和比较差异。

### 2.2 哪些会话可以恢复

| 会话 | ID | 事件 / 工具调用 | 接手方式 |
| --- | --- | ---: | --- |
| 学校初建 | `session-81aef385-0896-490c-abeb-d2f274c419d7` | 395 / 93 | 回看 |
| 金融初建 | `session-0ca7aecc-be57-46d1-bb3e-1b3f322e4b53` | 455 / 117 | 回看 |
| 学校纠错 | `session-efad1cff-52cd-4fe2-8794-9e21a9b1f699` | 267 / 65 | **恢复同一会话继续** |
| 金融纠错 | `session-1c7758a3-c0e3-4837-8be9-cd9a1d59df09` | 283 / 81 | 回看，下一轮可从 after 新开 |

`review/sessions.json` 索引了 4 份原始 DSH 事件、62 条已应用变更及对应归档路径。已核实提交回执和 145 个查询引用的位置。引用可追溯只说明找得到当时的查询，不能证明文字结论正确。`review/index.html` 供离线阅读用户消息、助手公开回复、工具参数和结果。Codex 客户端的聊天历史未迁移，本手册末尾提供接手提示。

## 3. 首次准备新机器

### 3.1 要带走和自行准备的内容

| 内容 | 使用方式 |
| --- | --- |
| `semantic-lab-20261218.zip` | 主交接包。解压后顶层为 `SemanticLab` |
| `answer-image.tar.gz` | BIRD 答题基础镜像。只做知识纠错或历史重评时可暂不带。若要实际答题且本机没有同一镜像，需带上 |
| `SHA256SUMS.txt` | 校验当前主包及镜像，使用与 ZIP 同一次交付的版本 |
| Node.js、npm | 在 Windows 上按 Node.js 24.13.1 验证。项目最低版本见 `project/README.md`。首次安装需要访问依赖源或已有缓存 |
| BIRD Dev 20240627 | 自行下载并解压 11 个 SQLite 候选库，数据库文件未打包。`data/dev.json` 和两库 CSV 已带上，供维护实验使用 |
| Docker | 仅构建答题镜像和运行答题容器需要，原镜像为 Linux amd64 |
| 模型登录 | 在新机器独立 DSH 实例内配置 `minimax-cn`。包里不含 API Key、登录态、node_modules |

下列示例假设文件先放在 `D:\Transfer`，解压到 `D:\SemanticLab`。可替换本机路径，建议使用短路径。命令按顺序执行，任何一步失败先检查原因。不要把新版覆盖到已在运行的实例目录。

```powershell
Set-Location D:\Transfer
Get-FileHash .\semantic-lab-20261218.zip -Algorithm SHA256
Get-Content .\SHA256SUMS.txt
# 需要 Docker 答题时也核对镜像
if (Test-Path .\answer-image.tar.gz) {
    Get-FileHash .\answer-image.tar.gz -Algorithm SHA256
}
```

比对相应的 64 位十六进制哈希。确认 `D:\SemanticLab` 不存在后再解压。镜像保留压缩格式，和解压后的 `START-HERE.md` 放在同一层。

```powershell
Expand-Archive -LiteralPath .\semantic-lab-20261218.zip -DestinationPath D:\
if (Test-Path .\answer-image.tar.gz) {
    Copy-Item -LiteralPath .\answer-image.tar.gz -Destination D:\SemanticLab\
}
Set-Location D:\SemanticLab\project
node --version
npm --version
npm ci
npm run build
```

后文所有 Node 命令都从 `D:\SemanticLab\project` 执行，文件位置默认相对 `D:\SemanticLab`。运行脚本前保留包内的 `project`、`data`、`bird`、`review` 的相对位置。

### 3.2 连接自己下载的数据库

把 BIRD 发布包中的数据库压缩文件也解开。最稳妥的参数是**直接包含 11 个库子目录**的那一层。例如下面的结构。

```text
D:\bird\dev\dev_20240627\dev_databases\dev_databases\
  california_schools\california_schools.sqlite
  financial\financial.sqlite
  card_games\card_games.sqlite
  ... 另外 8 个库
```

```powershell
node connect.mjs "D:\bird\dev\dev_20240627\dev_databases\dev_databases"
```

脚本也能向下查找常见的 `dev_databases` 嵌套目录。成功时应输出 **11 行 OK** 并生成 `local-databases.json`。它会按 `bird/plan.json` 比对字节数和 SHA-256。即使暂时只恢复学校库，这版连接脚本也会核查完整的 11 库。维护时每个实例实际只配置目标库，BIRD 答题时模型从全部 11 库自行选择。

如果只移动了下载目录，重新执行 connect。后续 lab 命令会更新实例的 SQLite 连接。不要在数据库旁留下额外的同库备份文件，避免实例发现多个 SQLite 候选。迁移后旧回执仍保留原机器路径，库 ID 可能改变，续做时应按当前会话的实际发现重新查证。

## 4. 恢复学校库并完成盲测

### 4.1 确认这台电脑是否已建立实例

```powershell
Test-Path ..\instances\school\instance.json
Test-Path ..\instances\bank\instance.json
```

**只有对应文件不存在、且实例目录尚未创建时**才执行那一行 prepare。已存在时先读 `instance.json` 检查 mode 和 db，直接使用 check。prepare 会拒绝覆盖。若只留下半成品目录，保留它，用新名称重建，并在后续所有命令中替换名称。

```powershell
node lab.mjs prepare school resume
node lab.mjs prepare bank after
node lab.mjs check school
node lab.mjs check bank
```

下表是第一次成功恢复时的预期。每个实例都包含两库定义，所以看到 11 个资产是正常现象。

| 实例 | 目标库 | 预期源表 | 资产 / 字段 / 指标 / 卡 | 预期变更 | 用途 |
| --- | --- | ---: | --- | ---: | --- |
| school | california_schools | 3 | 11 / 109 / 39 / 7 | 53 | 继续原会话 |
| bank | financial | 8 | 11 / 109 / 39 / 7 | 62 | 保留上轮金融库结果，供合并使用 |

school 首次恢复应显示上文的学校纠错会话 ID、原有事件 267、当前事件 267。后续 check 允许追加新事件，仍检查开头 267 条与原记录一致。bank 此时只需要准备好副本，不必再开模型会话。

### 4.2 进入原会话

```powershell
node lab.mjs start school
```

1. 使用终端输出的完整 `dsh web` 地址。端口自动分配，首次访问保留认证参数。不要向他人分享这个地址。
2. 在该独立实例的 DSH 设置中配置模型，核对提供商 `minimax-cn`、模型 `MiniMax-M3.1-Flash`，维护会话推理强度 `Xhigh`。配置好后仍可等待额度恢复。
3. 展开左侧 **Default workspace**，点击 **学校库语义知识复核**，必要时点 **展开会话**。首次启动可能停在新建的空白会话。确认能看到原任务、预检及被中断的末尾记录。
4. 只有确认额度可用后，发送 `instances/school/prompt.txt` 的全文。只发一次，观察工具调用和目标是否继续。不要把本手册、历史审查、SQL、题号、已知错误或模型应得结论一起发过去。
5. 保持终端运行到会话停止。若原生 Goal 仍在续轮，等它结束或明确阻塞。额度临近上限时先在 UI 停止生成，等本轮结束和写入稳定，再用 Ctrl+C 关闭宿主。

续跑提示如下，内容与实例生成的文本一致。

> 继续上次未完成的 california_schools 自主复核和纠错，原范围不变。本轮允许读取工作区 california_schools/、dev.json、当前已配置的 SQLite 源库及知识和变更历史。运行环境迁移过，请先核实目标和变更状态，重新发现当前可用数据库，按需重新查证拟提交的结论。通过受管提案完成有依据的修正，核实发布并汇报剩余问题。

若提交后中断，重启**同一个** school 实例，查当前变更 ID、审批及发布状态。先确认哪些已经应用，再决定还需处理什么。不要因为未收到最终回复就重投整批。

## 5. 验收已发布结果

服务停止后，生成新的对比记录。

```powershell
node lab.mjs check school
node lab.mjs compare school
node lab.mjs compare bank
Get-ChildItem ..\instances\school\comparison-*.json |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
```

对照 `initial.json` 看 `comparison-*.json` 的 `diff` 和 `checks`。`diff` 含对象和变更记录的前后值，`checks` 仅核实本实验实例新增的变更。**bank 从 after 建立时已含 9 项金融修正。** 未再运行时，compare bank 应是 0 项新差异。原金融修正看 `review/financial-audit.json`，也可对比 `data/financial-after` 与 `data/baseline`。

按 `review/ACCEPTANCE.md` 逐条复算，复制 `review/RESULT-TEMPLATE.md` 记录本轮。核查范围、提案与回执、批准内容和当前知识是否一致，再评语义质量。保留待审、冲突、未提交或仍有旧说法的项目。若发现错误或越界，先保留原始结果，另开实验实例做修正，避免污染这轮盲测。

## 6. 在投入模型额度前重现同题结果

```powershell
node bench.mjs verify
```

这会校验 11 库哈希，将历史数据库 ID 按相对路径映射到本机，再使用项目评分器执行 4 × 9 份已保存 SQL。无需 Docker 或模型。输出在 `offline-时间戳`。预期四组均显示“逐题与历史一致”。若有差异，先解决输入或评分环境问题。

| 历史条件 | 学校 | 金融 | 总分 | 说明 |
| --- | ---: | ---: | ---: | --- |
| A | 2/5 | 2/4 | 4/9 | 基础数据库工具 |
| B | 2/5 | 4/4 | 6/9 | 增加原生说明工具 |
| C | 3/5 | 3/4 | 6/9 | B 加逐题 evidence |
| S | 2/5 | 4/4 | 6/9 | 原始知识及 v1，由模型主动查 Semantic |

这 9 题来自 100 题批次 `batch-1ad9714a-cc16-4d64-a510-adc478ec664c`，按原顺序取两个目标库的全部题目，顺序为 `19,124,27,134,103,20,147,56,4`。快照 ID 为 `a6567081385f91762be155497d4c834a1bfc9a366beec85de7da2e3ea56c4dc1`。题目、模型参数和评分输入见 `bird/plan.json`。历史路径供追溯，实际运行使用本地连接。

首次 S 每题都选对库，37 次知识调用中有 20 次检索，其中 10 次无匹配。6 题读取完整字段，未观察到读取完整资产、领域卡或指标。下一轮除了正确题数，还要看读取范围和 SQL 是否随知识变化。

## 7. 复测更新后的知识与 v2

### 7.1 准备答题环境

使用 Docker CLI 和引擎 26.0 或更高版本，Linux amd64 容器。先检查 `docker version` 的 Client 和 Server 都可用。以下两种路径选一种。镜像里只带运行环境和实验工具，数据库来自 connect 核对的本地快照。创建镜像时会把选定的知识副本加入本机镜像，勿公开推送。

**路径 A，已有原镜像或拿到了原电脑的镜像文件。** 严格复现实验建议使用这一路径。若本机尚未加载原镜像，将 `answer-image.tar.gz` 放在解压后的 `SemanticLab` 根目录。freeze 会自动加载。若同标签已有其他 ID，先换用独立 Docker 环境。当前 PowerShell 窗口如曾选过路径 B，先清除该窗口的覆盖。

```powershell
Remove-Item Env:SEMANTIC_LAB_BASE_ID -ErrorAction SilentlyContinue
docker version
```

原始标签为 `dsh-semantic-eval-bird:0.2.2-rc.5-native-v1`。镜像 ID 为 `sha256:200346d00d77692a67e53ec0743b57125e1055413955bb19cc2ba2ec523c3bf3`。镜像文件哈希见仓库 `handoff/SHA256SUMS.txt`，文件哈希和 Docker ID 分别核对。

**路径 B，仅从 Git 拉取了交接包。** 在解压出的 `project` 内执行。首次构建需能拉取基础镜像和安装依赖。独立标签避免覆盖原有同名镜像。构建失败请先排障，不要继续到 freeze。

```powershell
docker build --platform linux/amd64 -t dsh-semantic-lab:rebuilt-4944d97 -f packages/semantic-eval/headless/Dockerfile .
if ($LASTEXITCODE -ne 0) { throw '基础镜像构建失败' }
$env:SEMANTIC_LAB_BASE_ID = docker image inspect dsh-semantic-lab:rebuilt-4944d97 --format '{{.Id}}'
if ($LASTEXITCODE -ne 0 -or -not $env:SEMANTIC_LAB_BASE_ID) { throw '没有读到镜像 ID' }
```

此选择只在当前终端生效。后续新终端要再次 freeze 时，重新执行 inspect 赋值。freeze 将核对显式指定的 ID，并在 `freeze.json` 记录实际镜像信息。重建 ID 若有变化，建议在相同环境下加跑原始知识配 v1 的对照，报告注明环境差异。不要直接拿重建结果宣称与历史运行完全同条件。

### 7.2 冻结和模拟检查

确认两个实例都已停止改写知识。school 应是已完成纠错的学校实例，bank 是金融纠错后副本。若在学校库提交前运行，合并结果只含金融修正，不能称为两库纠错完成。

```powershell
node bench.mjs freeze updated school bank
Get-Content ..\frozen\updated\freeze.json
node bench.mjs smoke updated v2
```

freeze 以 `data/baseline` 为参照按相对文件路径取差异，合并两个实例中资产、字段、指标、领域卡的已发布内容，检查同文件冲突、来源标记和目录契约。`freeze.json` 的 changed 是文件与来源实例的映射，不能代替语义验收。检查其中是否确实有两个来源的预期修改。镜像 ID 在 `frozen/updated/image.id`。若这轮又改了知识，使用新名称重新 freeze。

当前 v1、v2 都沿用首次 S 的输入边界。只剔除答题副本中领域卡末尾的“## 依据”段，原知识不变。用户允许保留领域卡自然包含的业务口径，本次选择保持首次 S 的可比条件。模型从 11 个候选数据库自行选库，能调用 `search_knowledge`、`get_knowledge`、`resolve_knowledge_fields`、`match_metric`，也能查看 SQLite 结构和试查 SQL。答题进程不开放文件读取、原生 CSV 工具、题目 evidence、历史变更、目标库、参考 SQL 或写入权限。维护实验能读 dev.json，答题实验不能直接读它。

smoke 使用模拟工具请求走真实答题容器，不调用 MiniMax。应看到选库、检索、读取、查询、提交，最后为 `scored` 和 SQL `verified`。这一步只证明接线和提交可用。

### 7.3 真实模型复测

`run` 的四个参数依次为**新运行名、冻结名、提示词版本、提供模型配置的实例名**。以下最后一个 school 仅用于读取其 DSH 模型配置与凭据，答题知识来自 updated。先在 school 的工作台设置中配好模型并关闭服务，检查实际额度后再运行。

```powershell
node bench.mjs run combined updated v2 school
node bench.mjs report combined
```

每次 run 依次执行 9 题，每题启动独立 DSH 会话。试验不会登记为工作台正式策略。首次实验部分题曾并发执行，新脚本为串行，耗时只作参考。report 需要九份评分文件。按下表核对 `results/combined` 下的记录。

| 文件 | 核实内容 |
| --- | --- |
| `config.json`、`model.json` | 镜像 ID、完整提示词、模型及设置指纹、题号 |
| `progress.log` | 每题步骤、模型错误、中断点和最终 DONE |
| `<题号>/context.json` | 实际返回给模型的知识工具参数与结果。命中候选和读到全文分别计数 |
| `<题号>/answer.json` | 最终提交、选库、工具状态、会话 ID、模型请求数和用量 |
| `<题号>/score/results.json` | 当前 EX、原版 BIRD EX、状态及失败原因 |
| `summary.json` | report 生成的九题对照表、相对历史 S 的新增正确题和退步题 |

`results` 可能包含模型服务的配置路径。只分享需要的报告，不分享实例配置、凭据、终端认证地址或整个运行目录。

### 7.4 区分知识和提示词各自的影响

| 运行名 | 知识 | 提示词 | 主要比较 |
| --- | --- | --- | --- |
| 历史 S 或 replay | original | v1 | 旧基线，历史 S 为 6/9 |
| knowledgeOnly | updated | v1 | 与同环境 replay 比，观察知识修订后的差异 |
| promptOnly | original | v2 | 与同环境 replay 比，观察检索和推理方式变化 |
| combined | updated | v2 | 与 knowledgeOnly 比提示词影响，与 promptOnly 比知识影响 |

以下是可选对照，每一条 run 都会额外消耗模型额度，按需要分别执行。original 只冻结一次，无实例参数时直接读取原始基线。

```powershell
node bench.mjs freeze original
node bench.mjs smoke original v1

node bench.mjs run replay original v1 school
node bench.mjs report replay

node bench.mjs run knowledgeOnly updated v1 school
node bench.mjs report knowledgeOnly

node bench.mjs run promptOnly original v2 school
node bench.mjs report promptOnly
```

v1 提醒先查询已发布知识。v2 在 v1 上增加选表、数据粒度、范围、关联、空值、领域卡及同义概念核对。两份可读文本为 `bird/v1.txt`、`bird/v2.txt`，运行时真正采用 `project/trial-eval/src/model-gateway.ts` 中的定义。只改 txt 不会改变提示。每个 report 自动对照历史 S，同环境横向比较还需比较各自 summary 中同一个题号的 current。

## 8. 验证下一种维护方案

**维护和答题是两类实验。** 维护评估能否自主查证、改全关联对象、保留正确知识并停止重复提交。答题评估能否找到已发布定义并据此选择数据、生成 SQL。即使两者都使用 Semantic，输入与评价标准也不同。

| 假设 | 可以怎样试 | 应观察的证据 |
| --- | --- | --- |
| 新的维护指引能提升主动纠错 | 从相同 baseline 分别新开学校和金融实例，保持模型、来源和提问一致 | 17 组的完整修复、部分修复、新错和处理成本 |
| 上轮未解决的问题可在后续检查时自行发现 | 用 after 建新实例，独立核对金融库，再用同一实例重复原任务 | 遗漏是否减少，原本修对的知识是否保留，是否重复提交 |
| 新的答题提示能改善知识利用 | 固定一个知识快照，只换 v1、v2 | 是否读取完整资产和相关领域卡，最终 SQL 是否体现核实结果 |
| 工具检索本身仍有缺口 | 先回看未命中词和当时已存在的别名、字段绑定、资产 | 分清“没有调用”“调用没命中”“命中后误用”，再决定是否改工具 |

实验名用英文字母开头，最多 32 位，后续可用英文、数字、下划线或短横线。模式只在 prepare 时指定。

| 模式 | 知识起点 | 会话起点 |
| --- | --- | --- |
| resume | 原始双库 | 恢复学校库中断会话 |
| schools | 原始双库 | 新建学校盲测 |
| financial | 原始双库 | 新建金融盲测 |
| after | 金融纠错后双库 | 新建金融复核 |

```powershell
node lab.mjs prepare variant1 financial
node lab.mjs start variant1
# 在工作台新建 Semantic 会话，使用该实例的 prompt.txt，完成并停止服务后再比较
node lab.mjs compare variant1
```

要修改工作台指引或代码，先保留版本和差异，按项目协作指南处理，重新 build。原实验环境请留存。新方案用新实例，不把旧会话中已经得知的答案当作新盲测结果。答题镜像另用 `project/trial-image` 内冻结的 core 与 plugin。改工作台源码不会自动更新这些文件。只有测试答题工具变更时才在独立实验副本同步对应代码并重新 freeze。

## 9. 出错与恢复

| 现象 | 怎么排查和继续 |
| --- | --- |
| Git 拉取后找不到实例 | 实例在解压目录运行时创建。先找另一台机器上已有的 `instance.json`。首次创建用 prepare，不要把 ZIP 覆盖到已有实验目录 |
| 11 库缺失或哈希不同 | 对照 `bird/manifest.json` 查看目录、文件名、字节数和哈希。检查内层压缩包是否已解开、是否拿成训练集、是否有写入。连接失败时不会更新原配置 |
| prepare 报目录存在或数据清单不符 | 已存在实例先 check。未完整创建就换新名称。原始数据区若混入额外文件或被改动，另解压一份，保留有结果的旧目录 |
| 会话不在默认页面 | 查看 Default workspace 里的“学校库语义知识复核”，确认从 lab start 给出的地址打开，没有误进正式工作台 |
| 已移动准备好的实验目录 | DSH 工作区记录及会话绑定绝对路径。优先移回原路径。重解压 prepare 只恢复交接时刻，不含在新机器上追加的工作 |
| 查询工具看不到库 | 先 check，检查是否多出 SQLite 文件和 Windows 短路径别名。当前轮重新发现数据库，避免沿用迁移前 ID |
| 看见预检通过却没有新文件 | 查看 submit 工具回执、变更状态与 compare。预检不发布。待审或待结算要核实原记录，不重复提交 |
| freeze 报冲突、来源标记或校验错误 | 查看冲突文件和两边的修改，保留失败组。检查是否有跨库更新或正文仍引用原始资料。处理后换新组名，不要绕过检查 |
| Docker 找不到镜像或版本冲突 | 检查 Docker 环境和 `frozen/<组名>/image.id`。重新准备基础镜像时参考第 7 节，区分历史镜像与本地构建 |
| 模型绑定失败 | 在用于鉴权的实例检查提供商、模型和配置。对照 `model.json` 与 `bird/plan.json` 的 model。不要硬改期望指纹，改模型时新建独立实验并标明差异 |
| 运行因额度或网络中断 | 记录运行名、最后题号、最后状态。停止后保留 results。恢复时原样执行同一 run 命令，已评分题目跳过，已保存有效提交的可先重评。未保存答案的题可能再次消耗额度 |
| report 找不到评分 | 按题号查 `score/results.json` 和 `progress.log`。缺成绩时报告实际完成数，不把未完成题当成错误题 |
| 新方案想重跑同一题单 | 相同运行名表示续跑，不会完整重答。新跑次请换名，冻结输入也变动时换新的冻结名 |

## 10. 已验证的边界与后续留档

交接前在同一台 Windows 电脑的不同绝对路径验证了 npm 安装、构建、学校会话导入、267 条原始事件比对、工作台打开、两库连接和外部 11 库指纹。重评 36 个历史预测与原记录一致。使用模拟模型在 Docker 中测试了 v1、v2 的知识读取、SQL 查询和提交。没有在第二台实体电脑代为登录或运行，尚无新一轮真实模型成绩。生成新镜像所需的外部网络和依赖可用性请在目标机检查。

若后续再次交接，需要同时备份实际使用的项目差异、实例起点、最终知识、会话、回执、评分和冻结清单。先停止服务再保存。工作目录可能含密钥和认证信息，分享前单独检查。不要直接公开上传整份实例。保留原始 ZIP 作可复现实验起点，后续修改在副本中进行。

## 11. 给另一台电脑上的 Codex

下面这段只能交给开发助手，不能发往实验中的模型。

> 从项目 `docs/semantic-lab-handoff.md` 继续。先检查当前分支、交接包哈希、本机已有的 SemanticLab 实例和用户下载的 BIRD Dev 目录。不要覆盖已经运行过的实例，也不要对正式 .dsh/knowledge 做实验。先做离线恢复与重评。若 MiniMax 额度尚未恢复，不发起真实模型任务。恢复学校库“学校库语义知识复核”原会话，保持盲测，只发该实例生成的续跑提示。金融库使用 after，避免重复首轮。按验收清单逐项检查实际发布、遗漏、回归、新引入的错误和跨库影响。待学校库完成后冻结两库，先做 smoke，再按已授权的额度做 combined，对照首次 S 和 A/B/C 的九题结果。额外的单因素对照分别计费。报告应注明实际版本、镜像、输入、未完成项及证据位置，不把评分器差异直接当作业务错误。保留所有原始回执和进度。
