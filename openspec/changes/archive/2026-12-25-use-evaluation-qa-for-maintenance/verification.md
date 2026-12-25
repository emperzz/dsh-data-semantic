# 维护问答授权验收

在基线 `9e6497f` 上独立开发。Node 24.13.1，项目锁定的 DSH 0.2.2-rc.5，临时宿主、合成 SQLite、题集和模型响应。所有检查均在本检出或测试临时目录内完成。

## 对照结果

| 维度 | 证据 |
| --- | --- |
| 完整性 | 3 份增量共 7 项新增或修改的要求、13 个场景，无删除或更名。任务状态见 [任务清单](tasks.md)。 |
| 正确性 | 下表列出 7 项要求的实现和对应测试，覆盖 13 个场景。 |
| 一致性 | 对照 [设计](design.md) 核实受管解析、授权与历史、资料发布、DSH 工具和答题边界。没有引入新策略、外部依赖、报告分组或批次迁移。 |

以下路径以仓库根目录为起点。实现栏的文件分别位于 `packages/semantic-eval/src/`、`packages/semantic-plugin/src/`、`packages/semantic-fullpage/` 或 `packages/semantic-core/src/sqlite/`。用例文件位于 `tests/`。

| 验收内容 | 实现 | 用例 |
| --- | --- | --- |
| 逐库稳定划分、重启、顺序、扩大、两端及零题库 | `maintenance-split.ts:8`、`maintenance-percent.ts` | `semantic-eval-maintenance.test.mjs:197` |
| 保存、换库、撤销、重开、阻断重分、部分提交和并发准备 | `maintenance-documents.ts:53–90,109–160,213`、`sources.ts:127–181`、`evaluation-access.ts:80` | `semantic-eval-maintenance.test.mjs:48–165`、`semantic-eval-environment.test.mjs` |
| 维护与复核仅查授权资料，业务说明单独生成，原题集、失效文件、外部路径和回放不可用 | `maintenance-documents.ts:123–212`、`evaluation-access.ts:31–96` | `semantic-eval-descriptions.test.mjs`、`semantic-eval-kaggledbqa.test.mjs`、`semantic-eval-maintenance.test.mjs:166`、`semantic-eval-environment.browser.mjs` |
| 新建评测维护草稿，手动发送，正式环境不预填 | `src/client.tsx:377`、`semantic-context.mjs:42–67` | `semantic-eval-launcher.browser.mjs` |
| 建设委派按文件和数据库取交集，两轮独立复核保持只读 | `semantic-batch.mjs`、`semantic-reviewer.mjs`、`evaluation-access.ts:31–77` | `semantic-eval-environment.browser.mjs:17`、`host.test.mjs` |
| 答题材料隔离、B 本题提示、C 原文及定位检查、既有冻结不受影响 | `evaluation-worker-runtime.ts:39`、`maintenance-documents.ts:79`、`document-filter.ts:10`、`semantic.ts:40–73` | `semantic-eval-strategies.test.mjs:203–304`、`semantic-eval-semantic.test.mjs`、`semantic-eval-descriptions.test.mjs` |
| 数据源页面分库及合计、比例先存、授权保存、撤销、错误和正式隔离 | `src/sqlite-sources.tsx:21–137`、`sqlite-host.ts:7–35` | `semantic-eval-launcher.browser.mjs`、`sqlite-sources.browser.mjs`、`host.test.mjs:28` |

## 复现与修正

- 独立审阅发现 SQLite 配置先于授权写入时存在扩大范围的窗口。模拟单库授权配上全库配置，修复前可发现全部候选库。修复后发现、直接 ID 和重开均拒绝。另验证目录联接不妨碍撤销、算法不符时失效、撤销后 C 仍阻止照抄已开放的 BIRD 提示。四项修复通过独立静态复审。
- 复审提示短文本可能误拦正常定义。用 `1` 和 `id` 复现知识 ID 和普通单词被误判，改用单词完整值匹配后，含相同数字的领域卡可冻结。长提示抄录仍被阻止。检查无法识别所有改写，也可能拦截与原文相同的正当说明。
- 锁版 DSH 首轮验收发现复核预设加载过早未收到提炼提示。改为请求时判断环境后，三个角色的实际请求正文和读写权限通过核对。
- 作业夹具没有宿主创建的专用工作区，首轮评测组两项新增用例失败。补齐临时目录后两项定向通过。宿主组曾有一条旧请求缺比例，更新请求并补验访客和缺参拒绝。

## 合成规模检查

手工按下面的合成分布生成连续题号，遍历全部 101 个整数比例。逐库对比整数舍入、上一个比例的前缀和总数，并确认两组题号并集无重无漏。耗时分别约 0.15 秒和 0.76 秒。

| 数据集形状 | 各库题数 | 70% 维护 / 留出 |
| --- | --- | --- |
| 8 库 272 题 | 27、29、31、33、35、37、39、41 | 191 / 81 |
| 11 库 1,534 题 | 134 至 143 各一库，另 149 | 1,074 / 460 |

以上均为假设分布。浏览器 KaggleDBQA 夹具每库恰好 34 题，逐库舍入得到 192 / 80。真实版本的计数须按其实际分布确认。

## 第三步衔接

`maintenanceAssignment(home)` 返回宿主私有的 `basis`、`percent`、`databases` 和 `exposed`。按 `basis.algorithm`、`basis.dataset`、`basis.sha256` 和比例核对划分。各库的 `maintenance` 与 `holdout` 是题号数组。`exposed` 是保存授权时累计开放的题号，并不表示模型逐题读过。未授权库也有划分。

第三步可在冻结时核对题集摘要并保存这份归属，按冻结的题号对照结果。不要根据当前比例或选库回填历史批次。此次没有把划分写进批次或改变报告。

## 实测范围

- 构建、TypeScript 和样式检查通过。核心组 137 项通过，约 28 秒。宿主组 35 项通过，约 67 秒。两组均无跳过。
- 资料、授权和环境定向复测 24 项通过，约 135 秒。单词提示修正后再跑划分、业务文档和策略定向检查，5 项通过，约 61 秒。定向结果与分组有重叠。
- 评测组重跑 151 项，147 项通过，4 项按开关跳过，无失败，约 652 秒。运行期间补强了单词提示与固定题号检查，以上 5 项定向复测使用最终源码。
- 重新构建后，Chrome 和锁版 DSH 的 5 项浏览器用例全部通过，约 303 秒。覆盖主会话、建设和两轮复核、回放隔离、双数据集授权页面、正式 SQLite、设置重启与会话往返。检查了 1440 和 390 像素宽的预览。
- OpenSpec 全部 29 项严格校验通过。Git 差异、新文件空白和本地文档链接已核对。所查范围内没有遗留的阻断项。

## 未验证范围

评测组跳过 3 项 Docker 验收和 1 项 1,534 题整轮落盘恢复。未运行完整存储组、全部浏览器文件、真实数据集、在线模型或真实维护效果评估。未处理历史批次、真实工作知识、运行实例、Docker 镜像及原检出中的配置和构建产物。
