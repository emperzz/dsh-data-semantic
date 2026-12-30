# 开发索引

接手评测时先读[跨主机续测](../README.md#跨主机续测)和[当前进度](../handoff/README.md)。

按问题找[宿主与会话](#宿主与会话)、[知识建模](#知识建模)、[提案与审批](#提案与审批)或 [SQL 评测](#sql-评测)。表格第一列链接到现行规格，后两列给出代码入口和针对性测试。协作流程见 [AGENTS.md](../AGENTS.md)，运行和验收命令见 [README](../README.md#验证)。

## 从用户操作追到代码

- **工作台页面**。[client.tsx](../packages/semantic-fullpage/src/client.tsx) 将主面板接入 DSH，业务页签由 [workbench-panel.tsx](../packages/semantic-fullpage/src/workbench-panel.tsx) 选择。先在对应组件找按钮文字，再用请求路径常量查 [host.ts](../packages/semantic-plugin/src/host.ts) 里注册的处理函数。
- **会话工具**。在 [semantic-plugin/src](../packages/semantic-plugin/src/) 搜索[实际工具名](workbench.md#工具速查)，从 `execute` 找到领域调用。知识操作与工作台共用 [KnowledgeStore](../packages/semantic-core/src/catalog/knowledge-store.ts)。沿具体方法进入相邻的 `store-*.ts`。
- **启动与构建**。[dev.mjs](../scripts/dev.mjs) 准备专用 profile 并加载[实例配置](../scripts/dev.patch.yml)。[全页 bundle](../packages/semantic-fullpage/cordis.patch.yml) 注册插件和 Semantic 预设。构建宿主、Worker 和契约资源看 [plugin/build.mjs](../packages/semantic-plugin/build.mjs)，浏览器入口看 [fullpage/build.mjs](../packages/semantic-fullpage/build.mjs)。`lib/` 是生成目录。

例如，排查「同一个资产，为什么表单保存与助手提案的结果不同」时，先确认走的是哪条路径。

| 操作 | 在仓库中搜索的符号 |
| --- | --- |
| 「保存资产」 | [表单](../packages/semantic-fullpage/src/asset-form.tsx)的 `assetEditsPath` → `assetEditRequest` → `createAsset` 或 `editAsset` |
| 助手提出更新 | [工具](../packages/semantic-plugin/src/asset-proposal-tool.ts) `submit_asset_proposal` → `submitAssistantAssetUpdate` |
| 「变更」中审阅更新 | [审阅接口](../packages/semantic-plugin/src/review-api.ts)的 `assetUpdatesPath` → `reviewRequest` → `preflightAssetUpdate` 或 `approveAssetUpdate` |

这三条路径的资产写入都能在 [AssetUpdateStore](../packages/semantic-core/src/catalog/store-asset-update.ts) 找到。涉及目标列冲突时，再看 [column-patch.ts](../packages/semantic-core/src/changes/column-patch.ts)。查变更列表时，从 `changesPath` 追到 [store-query.ts](../packages/semantic-core/src/catalog/store-query.ts) 的 `listWorkbenchChanges`。资产创建、资产更新、指标、字段和领域卡提案按 ID 读取详情。文档历史使用 `listDocumentHistory(kind, id)`，人工编辑的快照按变更 ID 从 `getWorkbenchChangeDetail` 读取。人工写入示例见[文件仓储](../packages/semantic-core/schema/README.md#文件仓储)。

## 宿主与会话

| 任务与规格 | 实现入口 | 相邻测试 |
| --- | --- | --- |
| [启动、插件装配与 Semantic 身份](../openspec/specs/semantic-workbench/spec.md) | [bundle 入口](../packages/semantic-fullpage/host.mjs)、[原生预设](../packages/semantic-fullpage/cordis.patch.yml) | [启动](../tests/dev.test.mjs)、[宿主](../tests/host.test.mjs)、[预设](../tests/semantic-agent-preset.browser.mjs) |
| [Semantic 来源访问](../openspec/specs/semantic-workbench/spec.md#requirement-semantic-来源授权范围指引) | [预设工具守卫](../packages/semantic-fullpage/semantic-source-access.mjs)、[来源指引](../packages/semantic-plugin/skills/source-library.md) | [授权与失效](../tests/semantic-source-access.test.mjs)、[原生文件、搜索与 Office](../tests/semantic-source-access.browser.mjs) |
| [Semantic 实例摘要](../openspec/specs/semantic-workbench/spec.md#requirement-semantic-实例摘要) | [实例信息](../packages/semantic-plugin/src/instance-summary.ts)、[上下文注入](../packages/semantic-fullpage/semantic-context.mjs) | [摘要与隔离](../tests/semantic-grounding.test.mjs)、[会话上下文](../tests/semantic-grounding.browser.mjs) |
| [布局和侧栏](../openspec/specs/fullpage-shell-visuals/spec.md)、[工作台样式](../openspec/specs/workbench-visual-language/spec.md) | [外壳](../packages/semantic-fullpage/src/client.tsx)、[共享样式](../packages/semantic-plugin/src/workbench.css)、[设计令牌](../packages/semantic-plugin/src/workbench-tokens.css) | [样式注入](../tests/style-injection.test.mjs)、[浏览器布局](../tests/workbench-styles.browser.mjs) |
| [询问助手、草稿与引用](../openspec/specs/assistant-object-context/spec.md) | [按钮与反馈](../packages/semantic-fullpage/src/ask-assistant.tsx)、[引用插入](../packages/semantic-fullpage/src/assistant-object-context.ts) | [引用逻辑](../tests/assistant-object-context.test.mjs)、[原生会话](../tests/assistant-object-context.browser.mjs) |
| [知识盘点、检索与候选预检](../openspec/specs/assistant-knowledge-discovery/spec.md) | [工具参数](../packages/semantic-plugin/src/knowledge-discovery-tools.ts)、[目录与匹配](../packages/semantic-core/src/catalog/knowledge-discovery.ts)、[结构化引用](../packages/semantic-core/src/catalog/document-references.ts)、[分页与双向展开](../packages/semantic-core/src/catalog/knowledge-page.ts) | [范围与异常](../tests/host.test.mjs)、[会话查询与预检](../tests/assistant-knowledge-discovery.browser.mjs) |
| [工作台技能](../openspec/specs/managed-assistant-skills/spec.md) | [默认 Markdown](../packages/semantic-plugin/skills/)、[注册与实例覆盖](../packages/semantic-plugin/src/managed-skills.ts)、[管理页](../packages/semantic-fullpage/src/managed-skills.tsx) | [实例存储](../tests/managed-skills.test.mjs)、[会话调用](../tests/managed-skills.browser.mjs)、[单表分流](../tests/semantic-table-maintenance.test.mjs)、[提案闭环](../tests/semantic-table-maintenance.browser.mjs) |
| [SQLite 发现与只读查询](../openspec/specs/sqlite-data-source/spec.md) | [数据源页](../packages/semantic-fullpage/src/sqlite-sources.tsx)、[接口与工具](../packages/semantic-plugin/src/sqlite-host.ts)、[发现](../packages/semantic-core/src/sqlite/sources.ts)、[查询 Worker](../packages/semantic-core/src/sqlite/worker.ts) | [读写边界](../tests/sqlite-sources.test.mjs)、[快照、取消与超时](../tests/sqlite-worker.test.mjs)、[页面与会话](../tests/sqlite-sources.browser.mjs) |

## 知识建模

核对 Semantic 助手的建模指引时，先看[默认技能](../packages/semantic-plugin/skills/)，再对照[指标口径与回执](../tests/semantic-knowledge-modeling.test.mjs)和[原生 Office 读取及跨对象提案](../tests/semantic-knowledge-modeling.browser.mjs)。

| 任务与规格 | 实现入口 | 相邻测试 |
| --- | --- | --- |
| [单文档契约与目录规则](../openspec/specs/knowledge-contract-validation/spec.md) | [契约与样例](../packages/semantic-core/schema/README.md)、[单个候选](../packages/semantic-core/src/validation/candidate.ts)、[目录校验](../packages/semantic-core/src/catalog/validate-catalog.ts)、[公开导出](../packages/semantic-core/src/index.ts) | [契约](../tests/knowledge-contract.test.mjs)、[跨文档引用](../tests/knowledge-catalog.test.mjs) |
| [存储、扫描与历史](../openspec/specs/knowledge-storage/spec.md) | [目录扫描](../packages/semantic-core/src/catalog/scan.ts)、[写入与锁](../packages/semantic-core/src/catalog/store-core.ts)、[原子写入](../packages/semantic-core/src/fs/atomic-write.ts) | [知识存储](../tests/knowledge-storage.test.mjs) |
| [资产目录](../openspec/specs/asset-catalog-navigation/spec.md)、[契约元数据](../openspec/specs/asset-schema-metadata/spec.md)、[全页工作流](../openspec/specs/fullpage-asset-workflow/spec.md) | [目录](../packages/semantic-fullpage/src/asset-directory.tsx)、[表单](../packages/semantic-fullpage/src/asset-form.tsx)、[列绑定](../packages/semantic-fullpage/src/asset-binding-picker.tsx)、[元数据](../packages/semantic-plugin/src/asset-metadata.ts) | [元数据](../tests/asset-schema-metadata.test.mjs)、[资产表单与目录](../tests/asset-workbench.browser.mjs)、[工作台与会话](../tests/workbench.browser.mjs) |
| [字段、领域卡与指标的人工维护](../openspec/specs/knowledge-object-workflows/spec.md) | [目录与历史](../packages/semantic-fullpage/src/knowledge-object-directory.tsx)、[表单](../packages/semantic-fullpage/src/knowledge-object-form.tsx)、[写入](../packages/semantic-core/src/catalog/store-knowledge-object.ts) | [领域规则](../tests/knowledge-object-workflows.test.mjs)、[表单操作](../tests/knowledge-object-workflows.browser.mjs) |
| [指标同口径判断与依赖](../openspec/specs/metric-discovery/spec.md) | [计算校验](../packages/semantic-core/src/metrics/catalog-validation.ts)、[口径匹配](../packages/semantic-core/src/metrics/discovery.ts)、[依赖图](../packages/semantic-core/src/metrics/dependency-graph.ts)、[草稿提示](../packages/semantic-fullpage/src/metric-draft-discovery.tsx) | [口径规则](../tests/metric-discovery.test.mjs)、[编辑与展开](../tests/metric-discovery.browser.mjs) |

## 提案与审批

| 任务与规格 | 实现入口 | 相邻测试 |
| --- | --- | --- |
| [审阅差异与证据](../openspec/specs/review-comparison/spec.md) | [变更列表](../packages/semantic-fullpage/src/changes.tsx)、[审阅操作](../packages/semantic-plugin/src/proposal-reviews.tsx)、[差异计算](../packages/semantic-plugin/src/review-diff.ts) | [差异](../tests/review-diff.test.mjs)、[资产审阅](../tests/asset-workbench.browser.mjs)、[提案与重启](../tests/workbench.browser.mjs) |
| [提案查重](../openspec/specs/batch-proposals-and-auto-review/spec.md#requirement-提案按完整候选阻止重复受理和发布)、[相似提示](../openspec/specs/assistant-knowledge-discovery/spec.md#requirement-创建时提示文本相似的已有定义) | [受理与批准](../packages/semantic-core/src/catalog/store-core.ts)、[完整候选比较](../packages/semantic-core/src/catalog/proposal-comparison.ts)、[文本相似度](../packages/semantic-core/src/catalog/proposal-similarity.ts) | [单项、批次、并发与恢复](../tests/proposal-duplicates.test.mjs)、[联合包成员](../tests/asset-dependency-import.test.mjs) |
| [资产创建](../openspec/specs/asset-creation-review/spec.md)、[资产更新](../openspec/specs/asset-update-review/spec.md)、[列冲突与替代](../openspec/specs/extended-asset-update-review/spec.md) | [创建提案](../packages/semantic-core/src/catalog/store-asset-creation.ts)、[更新与预检](../packages/semantic-core/src/catalog/store-asset-update.ts)、[变更记录规则](../packages/semantic-core/src/changes/asset-update.ts) | [创建](../tests/asset-creation-review.test.mjs)、[更新](../tests/asset-update-review.test.mjs) |
| [指标提案](../openspec/specs/metric-proposal-review/spec.md)、[字段与领域卡提案](../openspec/specs/knowledge-object-workflows/spec.md) | [指标工具](../packages/semantic-plugin/src/metric-proposal-tool.ts)、[指标审批](../packages/semantic-core/src/catalog/store-metric-proposal.ts)、[字段和领域卡工具](../packages/semantic-plugin/src/knowledge-proposal-tool.ts) | [指标审批](../tests/metric-proposal-review.test.mjs)、[字段和领域卡审批](../tests/knowledge-object-proposals.browser.mjs) |
| [批量提交与自动审批](../openspec/specs/batch-proposals-and-auto-review/spec.md) | [批次处理](../packages/semantic-core/src/catalog/store-batch.ts)、[自动审批入口](../packages/semantic-core/src/catalog/knowledge-store.ts)、[策略设置](../packages/semantic-fullpage/src/auto-review-policy.tsx) | [重试](../tests/batch-proposals-and-auto-review.test.mjs)、[策略设置](../tests/batch-proposals-and-auto-review.browser.mjs) |
| [资产与依赖联合建档](../openspec/specs/asset-dependency-import/spec.md) | [导入计划与发布](../packages/semantic-core/src/catalog/store-asset-import.ts)、[计划审阅](../packages/semantic-fullpage/src/asset-import-review.tsx) | [发布与恢复](../tests/asset-dependency-import.test.mjs)、[审阅](../tests/asset-dependency-import.browser.mjs) |
| [挂载下游](../openspec/specs/audited-lineage-attachment/spec.md) | [血缘写入](../packages/semantic-core/src/catalog/store-lineage.ts)、[预览与确认](../packages/semantic-fullpage/src/lineage-attachment.tsx) | [挂载](../tests/audited-lineage-attachment.test.mjs)、[历史和恢复](../tests/audited-lineage-attachment.browser.mjs) |
| [删除与改名](../openspec/specs/reference-safe-delete-and-rename/spec.md) | [引用保护](../packages/semantic-core/src/catalog/store-maintenance.ts)、[阻断提示](../packages/semantic-fullpage/src/document-maintenance.tsx) | [引用保护](../tests/reference-safe-maintenance.test.mjs)、[页面确认](../tests/document-maintenance.browser.mjs) |

## SQL 评测

[受管数据集](../README.md#下载评测数据集)的入口为[下载任务](../packages/semantic-plugin/src/dataset-download.ts)、[解包与内容检查](../packages/semantic-plugin/src/dataset-install.ts)和[清单及路径解析](../packages/semantic-plugin/src/evaluation-datasets.ts)。对应[传输、发布及重试测试](../tests/semantic-eval-datasets.test.mjs)。

默认环境的创建、进程和停止入口见 [evaluation.mjs](../scripts/evaluation.mjs) 和 [evaluation-host.mjs](../scripts/evaluation-host.mjs)。装配见 [评测预设](../scripts/evaluation.patch.yml)，身份与来源检查见 [环境路径](../packages/semantic-plugin/src/evaluation-environment.ts) 和 [Agent 权限](../packages/semantic-plugin/src/evaluation-access.ts)。对应[实例测试](../tests/semantic-eval-environment.test.mjs)和[锁版 DSH 浏览器验收](../tests/semantic-eval-environment.browser.mjs)。

[正式页环境列表](../packages/semantic-fullpage/src/evaluation-environments.tsx)和[本机认证、停止控制](../packages/semantic-plugin/src/evaluation-launcher.ts)对应[评测环境规格](../openspec/specs/evaluation-environment/spec.md)。用[启动器测试](../tests/semantic-eval-launcher.test.mjs)查进程与权限，用[跨标签验收](../tests/semantic-eval-launcher.browser.mjs)查会话和重开。两者通过 [launcherFixture](../tests/support/dev-host.mjs) 复制启动脚本到临时检出目录，单改正式实例路径仍会指向原检出的评测目录。

复现页面操作看[评测指南](evaluation.md)。先区分问题出现在[工作台调度与展示](../openspec/specs/evaluation-web/spec.md)，还是[数据、答题和判分](../openspec/specs/evaluation-offline/spec.md)。工作台界面入口为 [evaluation.tsx](../packages/semantic-fullpage/src/evaluation.tsx)，跨层类型在 [evaluation-api.ts](../packages/semantic-plugin/src/evaluation-api.ts)。从 `results` 选择来源后，单批和汇总分别读取 `overview`、`round-overview`，在 [evaluation-strategies.ts](../packages/semantic-fullpage/src/evaluation-strategies.ts) 汇总并对照。单执行报告和逐题证据分别查 `report`、`question`，复核作业和查证会话查 `reviews`、`review`。

| 问题 | 实现入口 | 相邻测试 |
| --- | --- | --- |
| 维护问答比例、授权历史和分批读取 | [逐库划分](../packages/semantic-eval/src/maintenance-split.ts)、[资料发布和累计授权](../packages/semantic-plugin/src/maintenance-documents.ts)、[数据源页面](../packages/semantic-fullpage/src/sqlite-sources.tsx) | [稳定性和失效](../tests/semantic-eval-maintenance.test.mjs)、[维护和独立复核](../tests/semantic-eval-environment.browser.mjs) |
| KaggleDBQA 题号、原始划分、维护说明与授权 | [题集](../packages/semantic-eval/src/dataset.ts)、[原生说明](../packages/semantic-eval/src/descriptions.ts)、[维护边界](../packages/semantic-plugin/src/evaluation-access.ts) | [数据与授权](../tests/semantic-eval-kaggledbqa.test.mjs)、[容器](../tests/semantic-eval-docker-snapshot.test.mjs) |
| 保存设置、冻结题单、跨批计划或重启恢复 | [设置](../packages/semantic-plugin/src/evaluation-settings.ts)、[作业](../packages/semantic-plugin/src/evaluation-jobs.ts)、[控制库](../packages/semantic-plugin/src/evaluation-control.ts)、[计划](../packages/semantic-plugin/src/evaluation-plan.ts)、[执行 Worker](../packages/semantic-plugin/src/evaluation-worker-runtime.ts) | [作业与恢复](../tests/semantic-eval-jobs.test.mjs)、[策略与资料](../tests/semantic-eval-strategies.test.mjs)、[跨批计划](../tests/semantic-eval-rounds.test.mjs)、[工作台](../tests/semantic-eval.browser.mjs) |
| 策略、题目提示、说明查阅或模型请求 | [策略定义](../packages/semantic-eval/src/strategies.ts)、[预检与答题资料](../packages/semantic-plugin/src/evaluation-material.ts)、[临时只读文件](../packages/semantic-eval/src/material.ts)、[原生说明](../packages/semantic-eval/src/descriptions.ts)、[本地知识](../packages/semantic-eval/src/semantic.ts)、[模型请求](../packages/semantic-eval/src/model-gateway.ts)、[容器入口](../packages/semantic-eval/headless/runner.mjs) | [说明资料](../tests/semantic-eval-descriptions.test.mjs)、[知识资料](../tests/semantic-eval-semantic.test.mjs)、[受限答题](../tests/semantic-eval-headless.test.mjs) |
| 库版本、挂载或 Docker 预检 | [宿主快照](../packages/semantic-eval/src/snapshot.ts)、[卷发布](../packages/semantic-eval/src/docker-snapshot.ts)、[镜像与容器](../packages/semantic-eval/src/container.ts) | [快照复用](../tests/semantic-eval-docker-snapshot.test.mjs) |
| 预测、EX 判定或导出 | [CLI](../packages/semantic-eval/src/cli.ts)、[评分输入和提交](../packages/semantic-eval/src/inputs.ts)、[批次记录](../packages/semantic-eval/src/batch.ts)、[评分](../packages/semantic-eval/src/run.ts)、[完整结果比较](../packages/semantic-core/src/sqlite/comparison.ts) | [评分](../tests/semantic-eval.test.mjs)、[批次](../tests/semantic-eval-batch.test.mjs) |
| 复核任务与裁判 | [作业执行](../packages/semantic-plugin/src/evaluation-review-worker.ts)、[复核工具](../packages/semantic-plugin/src/evaluation-judge.ts)、[结果](../packages/semantic-plugin/src/evaluation-reviews.ts) | [受理和恢复](../tests/semantic-eval-review.test.mjs)、[裁判](../tests/semantic-eval-judge.test.mjs) |
| 单批与汇总数字不一致、刷新或同题分组 | [报告读取与归属核验](../packages/semantic-plugin/src/evaluation-host.ts)、[报告 Worker](../packages/semantic-plugin/src/evaluation-report-worker.ts)、[配对计算](../packages/semantic-eval/src/report-comparison.ts)、[分组](../packages/semantic-fullpage/src/evaluation-groups.ts) | [报告](../tests/semantic-eval-web.test.mjs)、[分组](../tests/semantic-eval-groups.test.mjs) |

## 复现与历史依据

- 工作台的起点见阶段 0 的[架构与迁移路线](../openspec/changes/archive/2026-12-01-bootstrap-semantic-workbench/design.md)和[验收记录](../openspec/changes/archive/2026-12-01-bootstrap-semantic-workbench/verification.md)。当前行为见[工作台规格](../openspec/specs/semantic-workbench/spec.md)。
- 从 Myceloom 迁移知识框架时，参考其契约、领域实现与相邻测试。用临时空知识目录和合成样例验收。旧实例的资产、会话、变更记录及旧助手的读取和权限封装不在迁移范围内。
- 需要空实例、模型调用或合成数据时，可复用[临时宿主](../tests/support/dev-host.mjs)、[合成提案模型](../tests/support/proposal-model.mjs)、[订单样例](../tests/support/orders-fixture.mjs)、[SQLite 样例](../tests/support/sqlite-fixture.mjs)、[BIRD Dev 样例](../tests/support/evaluation-fixture.mjs)和 [KaggleDBQA 样例](../tests/support/kaggle-fixture.mjs)。
- 追溯跨阶段决定时，查[知识契约兼容审查](legacy-contract-compat-review.md)、[工作台迁移路线](workbench-visual-roadmap.md)或 [评测开发交接](evaluation-roadmap.md)。对应阶段的设计和验收证据保留在[归档](../openspec/changes/archive/)。
- 评估 Semantic 自主维护时，查[第二阶段知识工具与数据理解](semantic-stage-two-acceptance.md)和[第三阶段全库自主构建](semantic-stage-three-acceptance.md)的同题对照、实际变更与未通过案例。
