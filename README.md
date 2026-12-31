# DSH 语义工作台

**DSH 语义工作台让数据团队和 AI 助手共用一套业务定义。** 你可以把表结构、字段含义、指标算法和业务规则放进同一个知识库，也可以让助手根据文档和数据持续维护它。

一笔退款周一申请、周三审核通过，应该计入哪天的报表？数据库里两个日期都有，光看列名很难选。你可以在工作台里记下财务确认的规则，例如“按审核通过日入账”。下次问“本周退款额是多少”时，助手可以查阅这条规则，解释选了哪个日期、为什么这样算。

工作台以 DeepSeek Harness（DSH）插件运行，目前处于开发阶段。**无需模型或数据库就能试用**。接入本机 SQLite 快照后可以只读查数，配置模型后可以让 Semantic 助手查证、答疑和维护知识。

[安装与启动](#安装与启动) · [保存第一张领域卡](#保存第一张领域卡) · [用自己的数据](#用自己的数据) · [评测结果与局限](#评测结果与局限) · [完整使用指南](docs/workbench.md)

## 它能帮你做什么

- **让不同报表用同一套定义。** 在「资产」里写清退款表的一行代表一笔申请还是一件商品。在「字段」里定义退款状态，供多张表共用。在「指标」里说明哪些状态计入退款额、金额单位如何换算。
- **让助手先查证，再补缺。** 给它一份数据字典、一张表或一个业务主题。助手可以比对已有定义、查阅获准的文档和数据，复用已有知识，把需要补充或修正的内容提交给你审阅。
- **看清一次改动的影响。** 改口径前可以查哪些表和指标引用了它。收到提案后，可以对照原文、修改内容和证据决定是否批准。发布后仍能查到变更历史。

<a name="本地开发"></a>

## 安装与启动

准备 **Node.js 24.10 或更高版本** 和 **npm**。项目已锁定 DSH `0.2.2-rc.5`，无需全局安装。已有项目代码时，跳过前两行，在仓库根目录执行其余命令。

```sh
git clone https://github.com/emperzz/dsh-data-semantic.git
cd dsh-data-semantic
npm ci
npm run build
npm run dev
```

1. 在浏览器打开终端 `dsh web:` 后面的**完整地址**。首次访问需要其中的认证参数，请勿分享这个地址。
2. 在「预览版说明」点「继续」。如果出现「开始使用」，可点「添加 API Key」→「稍后配置」。
3. 从 DSH 左栏打开「语义工作台」。窄屏先点「导航」。首次进入时资产目录为空。

按 `Ctrl+C` 停止工作台。下次从同一目录运行 `npm run dev` 即可。默认地址为 `127.0.0.1:3080`，端口被占用时用 `npm run dev -- --port 0` 自动选择空闲端口。

## 保存第一张领域卡

领域卡用来记录跨表适用的业务规则。下面用一条虚构的退款规则试用。**手工保存会直接发布到当前知识库**，已有正式数据时请先[启动独立实例](#实例与数据)。

进入「领域知识」→「新建领域卡」，填入以下三项，其余保持默认。

| 表单项 | 示例 |
| --- | --- |
| 标题 | 退款入账规则 |
| 摘要 | 退款按审核通过日期入账。 |
| 正文（Markdown） | 退款审核通过后入账。例如，周一申请、周三审核通过的退款计入周三。 |

看到「结构和目录校验通过」后点「保存领域卡」。在详情页的「领域卡历史」中点「查看变更」，再点差异表格里的「正文」，核对「已保存」状态和新增内容。

![退款入账规则的变更记录，左侧对照保存前后的内容，右侧显示已保存的正文](docs/images/refund-rule-change.png)

**有模型时，试着问一个跨月的问题。** 在 DSH 的模型设置中配置可用模型，点「新建 Semantic」。回到领域卡详情点「询问助手」，在自动插入的引用后补上问题，检查草稿后发送。

> 一笔退款 3 月 31 日申请，4 月 2 日审核通过。应该计入哪个月？请引用这张卡的依据。

按示例规则，这笔退款应计入 **4 月**。可以检查助手是否说清了用审核通过日的理由。规则有例外时，继续让助手[提交更新提案](docs/workbench.md#再说明要发布什么)。

## 用自己的数据

### 从一张表开始

1. **接入快照。** 在「数据源」选择「单个文件」，填写运行 DSH 的机器上的 SQLite 快照绝对路径，点「保存数据源」。选库后在「只读 SQL」运行 `SELECT 1 AS ok`，应返回一行 `1`。[接入要求与查询示例](docs/workbench.md#接入-sqlite)
2. **准备业务依据。** 在 DSH 配置模型后，点「新建 Semantic」，上传获准提供给该模型的数据字典或业务说明。只有文档时，可以跳过接库，先让助手整理文档中明确的定义。模型调用可能产生费用。
3. **先分析，再建档。** 用自己的表名替换 `refunds`。先发第一条，确认助手找对了表、理解了业务含义，再发第二条。

   > 请结合附件和只读查询，检查 refunds 表一行代表什么，申请时间和审核通过时间分别对应哪一列。列出已有定义、证据和还需要我确认的地方。先不要提交提案。

   > 请为 refunds 表和相关字段建档，复用已有定义，只为有依据的缺口提交提案。返回变更编号和实际状态。

4. **核对后发布。** 新实例默认关闭自动审批。在「变更」按编号检查依据和差异，批准或拒绝提案。批准后回到对象详情确认结果。如果还有依赖这些定义的工作，回到原会话请助手继续。[审阅与恢复](docs/workbench.md#审阅与恢复)
5. **用一道熟悉的报表题检验口径。** 选一个已有核对结果的月份，比较助手的答案和原报表。如果有差异，先核对日期列、金额单位和重复记录的处理。

   > 请按已发布的退款入账规则，用 refunds 表统计 4 月每天的退款额。列出引用的定义和只读 SQL。如果还缺年份、金额单位或其他关键信息，请先问我。

### 按任务继续

| 你想做什么 | 入口 |
| --- | --- |
| 手工记录字段含义、计算公式，再绑定到表的列 | [手工建档](docs/workbench.md#手工建档) |
| 请助手检查已有知识是否过时或容易误解 | [复核已有知识](docs/workbench.md#复核已有知识) |
| 从一张表扩展到整库，或按业务主题整理多份文档 | [建设整个库或业务主题](docs/workbench.md#建设整个库或业务主题) |
| 分多轮完成任务，中途暂停或重启后继续 | [分轮维护多个对象](docs/workbench.md#分轮维护多个对象) |

## 评测结果与局限

**让模型查阅业务知识，生成的 SQL 会更准吗？** 先看建设知识库时未向助手开放的题目（留出题）。和只查数据库相比，使用知识库在 BIRD Dev 多答对 2 题，在 KaggleDBQA 少答对 3 题。样本很小，尚不能据此断言有稳定提升。

下表来自 [2026-12-30 评测交接包](handoff/README.md)，反映当时的知识库和答题策略。答题模型为 `MiniMax-M3.1-Flash`。A、B、C 三列是各策略的**答对题数**，只比较同一批次中三方都有有效评分的题目。

| 数据集与范围 | 可比题数 | A 只查数据库 | B 查库并用原始资料 | C 查库并用知识库 |
| --- | ---: | ---: | ---: | ---: |
| BIRD Dev 留出题 | 61 | 36 | 42 | 38 |
| KaggleDBQA 留出题 | 33 | 22 | 20 | 19 |
| BIRD Dev 含维护题 | 196 | 114 | 139 | 119 |
| KaggleDBQA 含维护题 | 100 | 56 | 58 | 52 |

- **可用资料会影响比较。** B 可以查原生说明，在 BIRD Dev 还会收到题目自带的提示。C 可以查已发布的知识。后两行合计了[维护题和留出题](docs/evaluation.md#核对维护集和留出集)，部分问答在建设知识库时已经开放，不能当作盲测成绩。
- **参考答案也会错。** 这里用 [EX1 执行判定](docs/evaluation.md#先看同题差异)，要求选对库，允许对提交结果选列、重排后和参考结果比较。以 KaggleDBQA 的 `question_id=10` 为例，题目问美国球员的平均年龄，参考 SQL 直接用去世年份减出生年份。SQLite 把缺失年份的空字符串当作 0，算出 **−865.21 岁**。与参考结果一致也可能违背业务常识。
- **公开题集与实际业务有差距。** 固定快照上的单次问答很难检验跨月口径变更、多个部门定义冲突或资料不全时的处理。判断是否适合自己的团队，还要看助手能否解释报表差异、在证据不足时请人确认，并在规则修订后用上新定义。

想自己对比，可以[先跑一道题](docs/evaluation.md#先跑一道题)、[按同题查看改善和退化](docs/evaluation.md#从同题差异定位改善和退化)，也可以[给已有 SQL 评分](docs/evaluation.md#给已有-sql-评分)。日常建档和问答无需下载评测数据或安装 Docker。

## 实例与数据

默认情况下，配置和会话保存在本机的 `.dsh/` 下，知识与变更记录在 `.dsh/knowledge/`。只读查询不会修改源数据库。使用助手时，文档内容和查询结果可能发送给你配置的模型，请先确认授权范围。

<details>
<summary>启动独立实例、指定存储位置或升级已有知识目录</summary>

`npm run dev` 将 `SEMANTIC_DSH_HOME` 解析为 DSH 的实例目录（下表的 `<home>`）。实例目录和知识目录的相对路径均从仓库根目录计算。

| 内容 | 默认位置 | 如何更改 |
| --- | --- | --- |
| DSH 配置、会话和工作区 | `.dsh/` | 启动前设置 `SEMANTIC_DSH_HOME` |
| 知识文档与变更记录 | `<home>/knowledge/` | `SEMANTIC_CATALOG_ROOT` |
| 工作台技能和 SQLite 数据源配置 | `<home>/semantic-skills/`、`<home>/semantic-sqlite-source.json` | 跟随实例目录 |

在仓库根目录另开终端，按系统选择一组命令。临时实例有自己的知识目录和会话，适合试用。

**macOS / Linux**

```sh
trial_home="$(mktemp -d)" && SEMANTIC_CATALOG_ROOT= SEMANTIC_DSH_HOME="$trial_home" npm run dev -- --port 0
```

**Windows PowerShell**

```powershell
$env:SEMANTIC_CATALOG_ROOT = $null
$env:SEMANTIC_DSH_HOME = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
npm run dev -- --port 0
```

需要长期使用时，请将实例放在固定目录，之后启动时指定同一路径。默认工作区位于 `<home>/deepseek-harness/default-workspace/`。升级已有自定义知识目录前，先备份并核对[自定义知识目录升级说明](packages/semantic-core/schema/README.md#自定义知识目录升级)。

</details>

## SQL 评测

在工作台打开「评测」，选择 BIRD Dev 或 KaggleDBQA，点「下载」并等到「已就绪」。**如需查看交接包中的历史结果，先按[跨主机续测](#跨主机续测)恢复，再点「进入」。** 新建评测可以直接点「进入」。

评测在独立实例中运行。关闭标签页或退出正式工作台后，评测作业仍会继续。需要停止时，先暂停答题并等待作业结束，再回到正式工作台点「停止」。

<details>
<summary>下载数据集、管理评测实例和跨主机续测</summary>

1. 首次进入会创建环境、选择空闲端口并在新标签页打开 DSH。按提示完成首次访问，核对顶部的数据集名称。若浏览器拦截弹窗，允许本机页面打开新标签后再试。
2. 在新页[选择维护范围](docs/evaluation.md#在评测环境维护知识)，或点「评测」查看批次、运行评测。首次答题前在该实例单独配置并[选择评测模型](docs/evaluation.md#先跑一道题)。浏览和刷新列表不会下载数据或启动评测进程。进入和重开本身不调用模型。
3. 切回正式页可继续原会话。点「再次进入」可复用运行中的环境。停止后再进入仍可使用原知识、设置、会话和批次。需要重新维护知识或在原题单重跑时，停止后可按数据集[初始化知识与维护会话、全部策略结果或单个策略结果](docs/evaluation.md#初始化评测环境)。

若无法确认状态，先点「刷新」。升级前启动的评测进程需要在原终端退出。目录、环境标记或权限异常时先核对原目录和备份，避免覆盖已有数据。请勿在运行期间替换目录或配置。

### 下载评测数据集

在正式页「评测」按需下载。传输和解压由正式宿主完成，可以关闭标签页。下载期间请保持该宿主运行。重新打开页面可查看当前文件和进度。出现中断、空间不足或校验失败时，排除原因后点「重试下载」。支持续传的来源会继续传输，已通过校验的文件可复用。网络需能访问下列来源及其下载域名。

| 数据集 | 版本与内容 | 下载量 / 建议可用空间 | 来源与许可 |
| --- | --- | --- | --- |
| BIRD Dev | 2024-06-27，1,534 题、11 库及原生说明 | 346 MB / 2.4 GB | [BIRD-SQL](https://bird-bench.github.io/) 的 Dev Set，CC BY-SA 4.0 |
| KaggleDBQA | `ab6325c9`，272 题、8 库及原生说明 | 92 MB / 600 MB | [作者仓库](https://github.com/Chia-Hsuan-Lee/KaggleDBQA/tree/ab6325c9b5749f2f3509a1f64299bfa30396e6b0)和 [Google Drive](https://drive.google.com/drive/folders/1g-Y9Up2_mtQijqUXBNcTWmsFIvsFnV7f)，[CC BY-SA 4.0](https://github.com/Chia-Hsuan-Lee/KaggleDBQA/blob/main/LICENSE.md)，另见[各库来源与许可](https://github.com/Chia-Hsuan-Lee/KaggleDBQA/blob/main/DATASETS.md) |

KaggleDBQA 的题集和数据库分站提供。若 `databases.zip` 下载失败，请检查宿主能否解析并访问 `drive.usercontent.google.com`。重试会检查本机已有文件。

两套数据固定存放于当前检出的 `.semantic-evaluations/datasets/`，子目录依次为 `bird-dev/`、`kaggledbqa/`，每套的 SQLite 均在各自的 `databases/` 中。题目、答案及原始文档均不应放入模型工作区。请勿在运行时修改受管文件。下载中间文件位于同级隐藏的 `.<数据集 ID>.partial/`。修复成功后异常旧目录保留为 `<数据集 ID>.previous-<随机 ID>`。空间估算不含旧目录、答题快照和 Docker 卷。

升级前请用旧版本停止正在运行的评测实例，再安装依赖、重新构建并重启正式宿主。本机控制接口已更名，旧版与新版宿主不能混用。工作台忽略原先登记的题集和候选库路径，不自动迁移历史知识、会话或批次。受管资源就绪后重新选择维护范围。

### 跨主机续测

仓库附有 [2026-12-30 评测交接包](handoff/README.md)。使用同一提交的程序和数据包。拉取代码不会改动本机实例。**已有同名实例时请使用新的检出目录**，恢复脚本会拒绝覆盖或合并。

1. 在新检出中按[安装与启动](#安装与启动)安装、构建并启动正式工作台。在「评测」中[下载要恢复的数据集](#下载评测数据集)，等到「已就绪」，**暂时不要点「进入」**。共享快照另需约 1.5 GB（BIRD Dev）和 400 MB（KaggleDBQA），还要为会话及评测文件留出空间。
2. 在仓库根目录另开终端，按需分别执行以下命令。只恢复一套时只需准备对应数据集。程序先检查包摘要、题集和库指纹，再按本机路径重建快照与授权资料，恢复知识、变更、提案批次、会话和评测进度。

   ```sh
   node handoff/restore.mjs bird-dev
   node handoff/restore.mjs kaggledbqa
   ```

3. 出现「已恢复」后，在正式工作台刷新并点「进入」。按[交接清单](handoff/README.md)核对汇总结果。查看报告、打开已有会话无需模型。若中途退出，未登记目录不会被启动器接管。确认没有进程在写入后，将本次未完成的目录移出，保留已下载的 `datasets/` 再试。
4. 需要答题时，在独立评测实例内配置原模型并[构建新执行所需的镜像](#从工作台运行批次)。先预检，核对待答题数再确认。需要自动审批时，由接手机所有者单独启用。

### 命令行管理同一环境

命令行默认使用 BIRD Dev。管理 KaggleDBQA 时，在同一命令后加 `--dataset kaggledbqa`，例如 `npm run eval -- start --dataset kaggledbqa` 和 `npm run eval -- stop --dataset kaggledbqa`。只运行 `npm run eval` 会按需创建并自动选端口。需要分开创建与启动时运行以下命令。

```sh
npm run eval -- create
npm run eval -- start
```

需要指定端口时运行 `npm run eval -- start --port 3090`。打开终端输出的完整 `dsh web:` 地址，或从正式工作台点「再次进入」。不要分享带有认证参数的地址。已运行的环境会拒绝重复启动。

运行 `npm run eval -- stop` 可停止从 Web 或命令行启动的实例，作业未结束时会提示先暂停或等待。命令行前台运行时也可以在作业结束后按 Ctrl+C。

每个检出目录的两套默认环境分别位于 `.semantic-evaluations/bird-dev/` 和 `.semantic-evaluations/kaggledbqa/`。各自独立存放实例内容，登记文件为 `semantic-evaluation.json`，运行目录为 `semantic-eval/`。启动器不沿用正式路径覆盖、模型密钥、会话或自动审批。详见[维护与资料边界](docs/evaluation.md#在评测环境维护知识)和[运行目录与备份](docs/evaluation.md#运行目录与备份)。

</details>

<details>
<summary>构建答题镜像、运行批次和复核结果</summary>

<a name="用受限-dsh-headless-答一道题"></a>

### 从工作台运行批次

两套数据集共用下列镜像。单批和跨批续答会自动使用当前策略的本地镜像。升级或重新构建后，可在原执行点「继续运行」，已保存的答卷无需重答。模型、指令、评分规则和数据库快照仍须通过校验。仅补评分无需答题镜像。

仅在需要让模型答题或验证容器时准备镜像。Docker CLI 和 Linux 引擎均需 26.0 或更高版本，以支持[命名卷子路径](https://docs.docker.com/engine/storage/volumes/#mount-a-volume-subdirectory)。Windows 可用 Docker Desktop 的 Linux 容器模式。

```sh
docker build -t dsh-semantic-eval:0.2.2-rc.5-native-v5 -f packages/semantic-eval/headless/Dockerfile .
```

使用 C 时，另外构建支持批量字段检索与双向引用查询的 Semantic 答题镜像。新版 C 提示不能用于旧执行的续答。要用新版回答剩余题目，请按题号另建固定批次。复用上一步的基础镜像。下面这一步不需要实例知识或网络。

```sh
docker build --network=none --pull=false -t dsh-semantic-eval:0.2.2-rc.5-semantic-v9 -f packages/semantic-eval/headless/Dockerfile.semantic .
```

在「评测 → 评测设置」核对受管数据并选择 DSH 模型。建议先[用固定批次跑一道题](docs/evaluation.md#先跑一道题)，再[设置并行题数](docs/evaluation.md#同时评测多道题)、[用 B 对照额外文本资料](docs/evaluation.md#在已有批次对照额外文本资料)、[用 C 查本地 Semantic 知识](docs/evaluation.md#使用本地-semantic-知识)或[安排评测](docs/evaluation.md#安排评测)。确认启动后会请求模型，可能产生费用。

### 在工作台浏览评测批次

从「评测 → 查看结果」进入[汇总或单批结果](docs/evaluation.md#在工作台浏览评测批次)，按[分组与逐题证据](docs/evaluation.md#从同题差异定位改善和退化)定位改善与退化。也可用命令行[查询单题](docs/evaluation.md#查询单题)。

### Agent 复核与备份

在独立评测工作台进入 [Agent 复核](docs/evaluation.md#agent-复核)，选择裁判模型并核对题目范围。启动会向模型发送题目、双方 SQL 和查证数据，可能产生费用。原始 EX0、EX1 和[外部 SQL 评分](docs/evaluation.md#给已有-sql-评分)无需模型。运行 `node packages/semantic-eval/src/cli.ts --help` 查看离线命令。升级前请[核对评测记录格式并备份登记文件和运行目录](docs/evaluation.md#运行目录与备份)。

</details>

## 开发与验证

[开发索引](docs/development.md) · [协作指南](AGENTS.md) · [按改动选择验证](AGENTS.md#按改动选择验证)

<details>
<summary>回归测试、知识目录校验和容器验收</summary>

### 验证

先完成[安装与构建](#安装与启动)，再按[改动范围](AGENTS.md#按改动选择验证)选择[定向回归](#定向回归)或下表中的测试组。运行浏览器用例或完整回归前，先准备好[浏览器](#浏览器测试)。测试会自行启动所需的临时宿主。

| 回归范围 | 命令 | 覆盖内容 |
| --- | --- | --- |
| 日常快测 | `npm test` 或 `npm run test:fast` | 契约、目录、指标、审阅差异、助手上下文、技能、来源权限、样式注入及评测报告分组计算 |
| 核心 | `npm run test:core` | 快测中的知识、助手和样式检查，另含 SQLite 只读查询、取消与文件边界 |
| 存储与审批 | `npm run test:storage` | 写入、并发、证据、审批、重试和完整中断恢复矩阵 |
| 宿主 | `npm run test:host` | DSH 装配、端口冲突、重启、接口与会话权限 |
| 评测 | `npm run test:eval` | 离线评分、报告、作业、Worker 和恢复。耗时较长，默认跳过全量规模验收 |
| 浏览器 | `npm run test:browser` | 全部 Playwright 文件，含评测页面 |
| 完整回归 | `npm run test:all` | 依次运行核心、存储、宿主、评测、浏览器，规模验收按需开启。每组末尾显示耗时，失败即停 |

快测从核心组和评测组中选取文件，完整回归不会重复跑快测。**所有入口默认关闭 Docker**，需要时[显式开启容器验收](#容器验收)。

新增测试放在 `tests/` 下。`*.browser.mjs` 和 `semantic-eval*.test.mjs` 自动收录，其余 `*.test.mjs` 在[分组清单](scripts/run-tests.mjs)中指定一组。漏分或重复分组会在启动时失败。

### 定向回归

从[开发索引](docs/development.md)找相邻文件。用 Node 的 `--test-name-pattern` 筛选场景，也可以在分组命令的 `--` 后传入。核对输出中确实出现了目标用例。

```sh
node --test tests/semantic-source-access.test.mjs
node --test --test-name-pattern="resumes a partially|diverged published" tests/asset-dependency-import.test.mjs
npm run test:eval -- --test-name-pattern="round plan binds only"
```

只检查评测报告分组计算可运行 `node --test tests/semantic-eval-groups.test.mjs`。评测组和完整回归默认检查 1,534 个题号的分配与计数，用 13 题验证跨批补跑。改动调度、存储或容量相关逻辑时，可在新 PowerShell 终端单独验收 1,534 题落盘补跑。该用例使用合成成绩，确认计划后立即暂停，答题调用次数为零。开关也适用于评测组和完整回归。

```powershell
$env:EVAL_TEST_SCALE = '1'
node --test --test-name-pattern="round plan on 1534" tests/semantic-eval-rounds.test.mjs
```

### 其他检查

| 检查项 | 命令 | 看什么 |
| --- | --- | --- |
| 宿主版本与装配 | `npm run dev -- --version` 和 `npm run dev -- --dump-config` | 核对锁定版本、`semantic-workbench`、`dsh-semantic-fullpage`、`catalogRoot` 和 `preset-semantic` |
| 类型和打包 | `npm run typecheck` 和 `npm run build` | TypeScript、宿主与浏览器构建 |
| 知识契约 | `npm run validate:schema` | 五类文档正反例、资产与字段模型覆盖 |
| 工作台样式 | `npm run validate:styles` | 共享样式、组件类和设计令牌 |

### 知识契约校验

保存示例后，可在另一终端只读校验默认知识目录。使用独立实例或自定义路径时，换成对应的知识目录。

```sh
npm run validate:catalog -- "./.dsh/knowledge"
```

全新实例只保存[示例领域卡](#保存第一张领域卡)后，应看到 `domain=1`、`change=1` 和 `0 diagnostics`。路径应指向包含 `assets/`、`fields/`、`metrics/`、`domain/`、`changes/` 的目录。子目录可缺省，已有空目录也能通过。无法读取或有诊断时退出码为 1。契约与目录校验均可脱离 DSH 运行。

### 浏览器测试

以下命令使用 Playwright 和临时 DSH 实例。已有 Chrome 时，可在 PowerShell 中设置 `$env:SEMANTIC_BROWSER_CHANNEL = 'chrome'` 并跳过 Chromium 安装。只检查建档流程可运行 `node --test tests/knowledge-object-workflows.browser.mjs`。

```sh
npx playwright install chromium
npm run test:browser
```

### 容器验收

构建工作台和[两个答题镜像](#从工作台运行批次)后，在装有 Chrome 的新 PowerShell 终端运行。用例使用临时目录和本地合成模型。只有 `EVAL_TEST_CONTAINER=1` 才会检查镜像并启用容器，镜像不可读时测试失败。此开关也适用于完整回归。关闭时仍验证设置保存与重启。

```powershell
$env:SEMANTIC_BROWSER_CHANNEL = 'chrome'
$env:EVAL_TEST_CONTAINER = '1'
node --test --test-name-pattern="recovery cleans only the container" tests/semantic-eval-jobs.test.mjs
node --test tests/semantic-eval-docker-snapshot.test.mjs tests/semantic-eval.browser.mjs
```

需要截图时，将相应变量设为独立输出目录。`SEMANTIC_SUMMARY_EVIDENCE_DIR` 用于同题结论，`SEMANTIC_PLAN_EVIDENCE_DIR` 用于执行计划，`SEMANTIC_GROUP_EVIDENCE_DIR` 用于分组，`SEMANTIC_B_EVIDENCE_DIR` 用于题目提示对照。

</details>

<details>
<summary>构建排错与直接用 DSH 启动</summary>

修改插件或页面源码后，执行 `npm run build` 并重启宿主。遇到 `Missing semantic workbench build` 时也先检查构建是否成功。

### 直接用 DSH 启动

需要排查原生 profile 时，可在安装构建后用 PowerShell 执行。`--dump-config` 会准备 `<home>/profiles/semantic-workbench-fullpage/`，随后由项目锁定的 CLI 加载。

```powershell
$env:DSH_HOME = Join-Path (Get-Location).Path '.dsh'
$env:SEMANTIC_DSH_HOME = $env:DSH_HOME
$env:SEMANTIC_CATALOG_ROOT = Join-Path $env:DSH_HOME 'knowledge'
npm run dev -- --dump-config
npx --no-install dsh --profile semantic-workbench-fullpage --patch ./scripts/dev.patch.yml
```

手工装配同版本 DSH 时，在 profile 的 `dsh.profile.bundles` 中依次列出 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app` 和 `dsh-semantic-fullpage`。将 `semantic-workbench` 的 `config.catalogRoot` 设为绝对路径。若已将配置写入 profile 的 `cordis.patch.yml`，可直接运行 `dsh --profile semantic-workbench-fullpage`。这个入口仅用于正式工作台。

</details>
