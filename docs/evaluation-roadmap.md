# Web 评测工作台开发交接

这里记录 DSH「语义工作台 → 评测」的分阶段交付。续做时先读 [AGENTS.md](../AGENTS.md)，在仓库根目录运行 `openspec list --json`，再进入该阶段的文档。

现行入口支持 BIRD Dev 和 KaggleDBQA。共用流程见[评测指南](evaluation.md)，数据准备和实例隔离见[受管数据集](../openspec/specs/evaluation-datasets/spec.md)与[评测环境](../openspec/specs/evaluation-environment/spec.md)。下文按原阶段保留归档名称。

## 批次与策略解耦

[P0 提案（已归档）](../openspec/changes/archive/2026-12-12-decouple-bird-batches-from-strategies/proposal.md) · [设计](../openspec/changes/archive/2026-12-12-decouple-bird-batches-from-strategies/design.md) · [验收清单](../openspec/changes/archive/2026-12-12-decouple-bird-batches-from-strategies/tasks.md) · [验收记录](../openspec/changes/archive/2026-12-12-decouple-bird-batches-from-strategies/verification.md) · [使用说明](evaluation.md#先跑一道题)

| 阶段 | 交付边界 |
| --- | --- |
| P0 | 先生成批次，按策略独立启动。分配和判分分开，已有报告一次只看一个来源。 |
| [P1（已归档）](../openspec/changes/archive/2026-12-12-show-bird-batch-strategy-overview/proposal.md) | 批次策略总览、同题差异与逐题证据。只保留冻结题单和独立执行的结果格式。[设计](../openspec/changes/archive/2026-12-12-show-bird-batch-strategy-overview/design.md) · [验收清单](../openspec/changes/archive/2026-12-12-show-bird-batch-strategy-overview/tasks.md) · [验收记录](../openspec/changes/archive/2026-12-12-show-bird-batch-strategy-overview/verification.md) |
| [P2（已归档）](../openspec/changes/archive/2026-12-13-show-bird-round-strategy-overview/proposal.md) | 整轮策略覆盖、同题变化、跨批下钻与返回。[设计](../openspec/changes/archive/2026-12-13-show-bird-round-strategy-overview/design.md) · [增量规格](../openspec/changes/archive/2026-12-13-show-bird-round-strategy-overview/specs/bird-web-evaluation/spec.md) · [任务](../openspec/changes/archive/2026-12-13-show-bird-round-strategy-overview/tasks.md) · [整轮验收](../openspec/changes/archive/2026-12-13-show-bird-round-strategy-overview/verification.md) |
| [P3（已归档）](../openspec/changes/archive/2026-12-13-analyze-bird-strategy-groups/proposal.md) | 内置策略复用、同题分组、用量变化及证据下钻。[设计与接入步骤](../openspec/changes/archive/2026-12-13-analyze-bird-strategy-groups/design.md) · [任务](../openspec/changes/archive/2026-12-13-analyze-bird-strategy-groups/tasks.md) · [验收](../openspec/changes/archive/2026-12-13-analyze-bird-strategy-groups/verification.md) · [复核修正与验收](../openspec/changes/archive/2026-12-13-fix-bird-report-consistency/verification.md) · [分组操作](evaluation.md#从同题差异定位改善和退化) |

P0、P1、P2、P3 已归档。现行行为见[工作台规格](../openspec/specs/evaluation-web/spec.md)和[离线规格](../openspec/specs/evaluation-offline/spec.md)。[整轮与批次总览使用说明](evaluation.md#在工作台浏览评测批次)介绍两种评分口径、同题对照与下钻入口。早期的[多执行](../openspec/changes/archive/2026-12-12-compare-bird-batch-executions/verification.md)和[原生文档](../openspec/changes/archive/2026-12-12-evaluate-bird-with-native-descriptions/verification.md)记录仅作开发沿革。

### 同题结论与整轮策略计划（已归档）

| 顺序 | 独立验收范围 | 归档记录 |
| --- | --- | --- |
| 1 | [同题结论、来源标识与成本](evaluation.md#在工作台浏览评测批次) | [提案](../openspec/changes/archive/2026-12-13-highlight-bird-matched-results/proposal.md) · [设计](../openspec/changes/archive/2026-12-13-highlight-bird-matched-results/design.md) · [增量规格](../openspec/changes/archive/2026-12-13-highlight-bird-matched-results/specs/bird-web-evaluation/spec.md) · [验收](../openspec/changes/archive/2026-12-13-highlight-bird-matched-results/verification.md) |
| 2 | [整轮策略预检、确认和恢复](evaluation.md#安排整轮策略) | [提案](../openspec/changes/archive/2026-12-13-schedule-bird-round-strategies/proposal.md) · [设计](../openspec/changes/archive/2026-12-13-schedule-bird-round-strategies/design.md) · [工作台规格](../openspec/changes/archive/2026-12-13-schedule-bird-round-strategies/specs/bird-web-evaluation/spec.md) · [恢复规格](../openspec/changes/archive/2026-12-13-schedule-bird-round-strategies/specs/bird-offline-evaluation/spec.md) · [验收](../openspec/changes/archive/2026-12-13-schedule-bird-round-strategies/verification.md) |

### 评测划分和答题资料简化（已归档）

[环境维护划分与统一分组](../openspec/changes/archive/2026-12-25-simplify-evaluation-maintenance-split/verification.md) · [按需准备答题资料](../openspec/changes/archive/2026-12-25-simplify-evaluation-strategy-materials/design.md) · [验收与切换核对](../openspec/changes/archive/2026-12-25-simplify-evaluation-strategy-materials/verification.md)

### 本地 Semantic 知识策略（已归档）

[使用指南](evaluation.md#使用本地-semantic-知识) · [提案](../openspec/changes/archive/2026-12-20-add-bird-semantic-strategy/proposal.md) · [设计](../openspec/changes/archive/2026-12-20-add-bird-semantic-strategy/design.md) · [答题与知识快照](../openspec/changes/archive/2026-12-20-add-bird-semantic-strategy/specs/bird-offline-evaluation/spec.md) · [调度与对照](../openspec/changes/archive/2026-12-20-add-bird-semantic-strategy/specs/bird-web-evaluation/spec.md) · [验收记录](../openspec/changes/archive/2026-12-20-add-bird-semantic-strategy/verification.md)

### BIRD 三策略调整（已归档）

[设计](../openspec/changes/archive/2026-12-22-merge-bird-text-strategies/design.md) · [验收记录](../openspec/changes/archive/2026-12-22-merge-bird-text-strategies/verification.md) · [现行策略与对照步骤](evaluation.md#在已有批次对照额外文本资料) · [旧运行目录处理](evaluation.md#运行目录与备份)

### 另一台机器从哪里开始

1. 后续开发遵循 [AGENTS.md](../AGENTS.md)，先检查活动变更和对应的增量规格。归档中的设计可用于定位实现与相邻测试。
2. 按[本地开发说明](../README.md#本地开发)安装锁定依赖。按 README [构建镜像](../README.md#从工作台运行和重评批次)和[验收容器](../README.md#容器验收)。实际评测从[题集与模型登记](evaluation.md#先跑一道题)开始。新机器请先下载受管数据集，在对应评测实例中配置模型。运行盘、模型凭据和评测数据集均无需放进 Git。合成夹具用临时目录生成，无需复制原机器的历史运行盘。
3. 各阶段优先用可控模型复现预期调用与状态，用真实锁版宿主和容器验证端到端边界。真实模型实测单列数据集版本、配置、样本和费用。合成答案只能验证功能。实际验证后勾选任务，归档时更新本表链接和[现行规格](../openspec/specs/evaluation-web/spec.md)。

归档中的策略编号只适用于当时的版本。

<a name="开发顺序"></a>

## 已归档的基础阶段

| 次序 | OpenSpec change | 可独立验收的交付 |
| --- | --- | --- |
| 1 | [browse-bird-evaluation-in-workbench（已归档）](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/proposal.md) · [设计](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/design.md) · [增量规格](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/specs/bird-web-evaluation/spec.md) · [任务](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/tasks.md) · [验收](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/acceptance.md) | 锁版 DSH 从工作台查看批次，实时查看已发布进度和逐题诊断。[验收记录](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/verification.md) · [主规格](../openspec/specs/evaluation-web/spec.md) |
| 2 | [control-bird-evaluation-from-workbench（已归档）](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/proposal.md) · [设计](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/design.md) · [增量规格](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/specs/bird-web-evaluation/spec.md) · [任务](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/tasks.md) · [验收](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/acceptance.md) | 同页预检和创建，宿主启动、题间暂停、继续和重启恢复，离线重评和回查。[验收记录](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/verification.md) |
| 3 | [configure-bird-evaluation-in-workbench（已归档）](../openspec/changes/archive/2026-12-09-configure-bird-evaluation-in-workbench/proposal.md) · [设计](../openspec/changes/archive/2026-12-09-configure-bird-evaluation-in-workbench/design.md) · [增量规格](../openspec/changes/archive/2026-12-09-configure-bird-evaluation-in-workbench/specs/bird-web-evaluation/spec.md) · [任务](../openspec/changes/archive/2026-12-09-configure-bird-evaluation-in-workbench/tasks.md) | 实例所有者从 Web 登记 BIRD 题集、候选数据库目录和模型，保存后可直接运行，宿主重启后继续加载。[验收记录](../openspec/changes/archive/2026-12-09-configure-bird-evaluation-in-workbench/verification.md) |
| 4 | [reuse-bird-database-snapshots（已归档）](../openspec/changes/archive/2026-12-09-reuse-bird-database-snapshots/proposal.md) · [设计](../openspec/changes/archive/2026-12-09-reuse-bird-database-snapshots/design.md) · [任务](../openspec/changes/archive/2026-12-09-reuse-bird-database-snapshots/tasks.md) · [验收](../openspec/changes/archive/2026-12-09-reuse-bird-database-snapshots/acceptance.md) | 同一版本的管理批次共享一套只读候选库，续跑和重评沿用绑定的版本。[验收记录](../openspec/changes/archive/2026-12-09-reuse-bird-database-snapshots/verification.md) |
| 5 | [sample-bird-evaluation-by-round（已归档）](../openspec/changes/archive/2026-12-09-sample-bird-evaluation-by-round/proposal.md) · [设计](../openspec/changes/archive/2026-12-09-sample-bird-evaluation-by-round/design.md) · [任务](../openspec/changes/archive/2026-12-09-sample-bird-evaluation-by-round/tasks.md) · [验收](../openspec/changes/archive/2026-12-09-sample-bird-evaluation-by-round/acceptance.md) | 设置每批题数，手动确认随机抽样，显示批次和轮次进度，全量判分后可开启下一轮。[验收记录](../openspec/changes/archive/2026-12-09-sample-bird-evaluation-by-round/verification.md) |

第一阶段的浏览 API、稳定批次 ID 和共享报告投影是第二阶段的输入。第三阶段复用第二阶段的宿主登记和批次执行器。第五阶段在第四阶段的共享快照验证完成后交付，轮次绑定快照版本。归档各阶段时更新本表及下游变更中受影响的链接。每个阶段完成后按实际执行记录验收与勾选任务，发布状态、口径和运行规则最终由主规格维护。

## 当前基线

- [离线评测规格](../openspec/specs/evaluation-offline/spec.md) 管理离线评分、受限单题、批次记录、续跑与重评。DSH 版本、安装、启动和容器验收命令见 [README](../README.md)，离线 CLI 用法见[评测指南](evaluation.md#离线重评)。
- 三阶段的既有证据依次为[离线评分](../openspec/changes/archive/2026-12-08-add-bird-offline-evaluation/verification.md)、[受限单题](../openspec/changes/archive/2026-12-08-run-single-bird-headless/verification.md)和[跨库两题续跑与重评](../openspec/changes/archive/2026-12-08-run-bird-batches/verification.md)。批次归档记录了真实数据下两题共用的磁盘规模、模型用量和验收镜像来源。
- 单题及批次归档后的 [SQL 发布前验证变更](../openspec/changes/archive/2026-12-08-verify-semantic-eval-answers/design.md) 更新了指令和验证要求。实现需以现行规格与代码为准。续跑仍需匹配创建时的运行契约。
- 普通数据源用于交互式只读查询，继续遵守 [SQLite 数据源规格](../openspec/specs/sqlite-data-source/spec.md)。评测器在稳定快照上比较完整结果，遵守 [完整结果 EX 规格](../openspec/specs/evaluation-offline/spec.md#requirement-full-execution-accuracy)。评测页沿用工作台导航和主题。本功能属现有 评测入口延伸。Myceloom 对照验收适用于迁移批次。见[全页交付路线](workbench-visual-roadmap.md)。
