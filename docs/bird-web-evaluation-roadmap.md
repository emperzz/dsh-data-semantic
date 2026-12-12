# BIRD Web 评测工作台开发交接

这里记录 DSH「语义工作台 → 评测」的分阶段交付。续做时先读 [AGENTS.md](../AGENTS.md)，在仓库根目录运行 `openspec list --json`，再进入该阶段的文档。

## 批次与策略解耦

[P0 提案（已归档）](../openspec/changes/archive/2026-12-12-decouple-bird-batches-from-strategies/proposal.md) · [设计](../openspec/changes/archive/2026-12-12-decouple-bird-batches-from-strategies/design.md) · [验收清单](../openspec/changes/archive/2026-12-12-decouple-bird-batches-from-strategies/tasks.md) · [验收记录](../openspec/changes/archive/2026-12-12-decouple-bird-batches-from-strategies/verification.md) · [使用说明](../README.md#从工作台运行和重评-bird-批次)

| 阶段 | 交付边界 |
| --- | --- |
| P0 | 先生成批次，按策略独立启动。分配和判分分开，已有报告一次只看一个来源。 |
| P1 | 以批次内各策略的总体表现为入口，再下钻到题目和执行证据。 |
| P2 | 从整轮各策略的总体表现进入批次，支持跨批同题对照。 |
| P3 | 按实际需求扩展策略和分析。 |

下表的 A/A 与 A/B 为重构前的历史基线。P0 已归档，现行行为见[工作台规格](../openspec/specs/bird-web-evaluation/spec.md)和[离线规格](../openspec/specs/bird-offline-evaluation/spec.md)。

## A/B 策略评测开发交接

同一个批次可以比较 A（原始题干、元数据与只读 SQL）和 B（可按需查阅随库文档）。阶段一已通过 A/A 验收，阶段二已用合成模型走通 A/B，并核验一份真实 Dev 发布的说明覆盖。实测范围和限制见下表的验收记录。后文五项是已交付的早期工作台路线。

| 顺序 | 开发包 | 本阶段完成的标志 |
| --- | --- | --- |
| 1 | [同批次多次策略执行（已归档）](../openspec/changes/archive/2026-12-12-compare-bird-batch-executions/proposal.md) · [设计与代码入口](../openspec/changes/archive/2026-12-12-compare-bird-batch-executions/design.md) · [实施和验收清单](../openspec/changes/archive/2026-12-12-compare-bird-batch-executions/tasks.md) · [A/A 验收与夹具](../openspec/changes/archive/2026-12-12-compare-bird-batch-executions/verification.md) | 同一批次的两次 A 可独立作答、恢复、查看和逐题比较，整轮正式结果仍由原执行提供。 |
| 2 | [原生文档评测（已归档）](../openspec/changes/archive/2026-12-12-evaluate-bird-with-native-descriptions/proposal.md) · [设计与数据样本](../openspec/changes/archive/2026-12-12-evaluate-bird-with-native-descriptions/design.md) · [实施和验收清单](../openspec/changes/archive/2026-12-12-evaluate-bird-with-native-descriptions/tasks.md) · [A/B 验收与样例](../openspec/changes/archive/2026-12-12-evaluate-bird-with-native-descriptions/verification.md) | 在阶段一的批次补跑 B，用固定版本的文档回答并对照结果，能核查一次实际查阅的原文。 |

### 另一台机器从哪里开始

1. 两个阶段均已归档。按上表查阅 A/A 和 A/B 的设计、验收与夹具。当前行为见[离线规格](../openspec/specs/bird-offline-evaluation/spec.md)和[工作台规格](../openspec/specs/bird-web-evaluation/spec.md)。
2. 后续开发遵循 [AGENTS.md](../AGENTS.md)，先检查活动变更和对应的增量规格。归档中的设计可用于定位实现与相邻测试。
3. 按[本地开发说明](../README.md#本地开发)安装锁定依赖；[工作台运行和容器验收](../README.md#从工作台运行和重评-bird-批次)给出 DSH 模型登记、Linux 容器引擎、镜像构建和浏览器测试入口。新机器要使用自己的运行目录、登记配置、模型和数据集路径。运行盘、模型凭据和 BIRD 数据集均无需放进 Git。合成夹具用临时目录生成，无需复制原机器的历史运行盘。
4. 各阶段优先用可控模型复现预期调用与状态，用真实锁版宿主和容器验证端到端边界。真实模型实测单列数据集版本、配置、样本和费用；合成答案只能验证功能。实际验证后勾选任务，归档时更新本表链接和[现行规格](../openspec/specs/bird-web-evaluation/spec.md)。

复验时按 [README 的原生说明对照步骤](../README.md#在已有批次对照原生说明)选择 B。合成模型的用例和界面截图见上表的 A/B 验收记录。

## 开发顺序

| 次序 | OpenSpec change | 可独立验收的交付 |
| --- | --- | --- |
| 1 | [browse-bird-evaluation-in-workbench（已归档）](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/proposal.md) · [设计](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/design.md) · [增量规格](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/specs/bird-web-evaluation/spec.md) · [任务](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/tasks.md) · [验收](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/acceptance.md) | 锁版 DSH 从工作台打开原位 CLI 批次，实时查看已发布进度和逐题诊断。[验收记录](../openspec/changes/archive/2026-12-09-browse-bird-evaluation-in-workbench/verification.md) · [主规格](../openspec/specs/bird-web-evaluation/spec.md) |
| 2 | [control-bird-evaluation-from-workbench（已归档）](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/proposal.md) · [设计](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/design.md) · [增量规格](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/specs/bird-web-evaluation/spec.md) · [任务](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/tasks.md) · [验收](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/acceptance.md) | 同页预检和创建，宿主启动、题间暂停、继续和重启恢复，离线重评和回查。[验收记录](../openspec/changes/archive/2026-12-09-control-bird-evaluation-from-workbench/verification.md) |
| 3 | [configure-bird-evaluation-in-workbench（已归档）](../openspec/changes/archive/2026-12-09-configure-bird-evaluation-in-workbench/proposal.md) · [设计](../openspec/changes/archive/2026-12-09-configure-bird-evaluation-in-workbench/design.md) · [增量规格](../openspec/changes/archive/2026-12-09-configure-bird-evaluation-in-workbench/specs/bird-web-evaluation/spec.md) · [任务](../openspec/changes/archive/2026-12-09-configure-bird-evaluation-in-workbench/tasks.md) | 实例所有者从 Web 登记 BIRD 题集、候选数据库目录和模型，保存后可直接运行，宿主重启后继续加载。[验收记录](../openspec/changes/archive/2026-12-09-configure-bird-evaluation-in-workbench/verification.md) |
| 4 | [reuse-bird-database-snapshots（已归档）](../openspec/changes/archive/2026-12-09-reuse-bird-database-snapshots/proposal.md) · [设计](../openspec/changes/archive/2026-12-09-reuse-bird-database-snapshots/design.md) · [任务](../openspec/changes/archive/2026-12-09-reuse-bird-database-snapshots/tasks.md) · [验收](../openspec/changes/archive/2026-12-09-reuse-bird-database-snapshots/acceptance.md) | 同一版本的管理批次共享一套只读候选库，保留旧批次及其续跑、重评能力。[验收记录](../openspec/changes/archive/2026-12-09-reuse-bird-database-snapshots/verification.md) |
| 5 | [sample-bird-evaluation-by-round（已归档）](../openspec/changes/archive/2026-12-09-sample-bird-evaluation-by-round/proposal.md) · [设计](../openspec/changes/archive/2026-12-09-sample-bird-evaluation-by-round/design.md) · [任务](../openspec/changes/archive/2026-12-09-sample-bird-evaluation-by-round/tasks.md) · [验收](../openspec/changes/archive/2026-12-09-sample-bird-evaluation-by-round/acceptance.md) | 设置每批题数，手动确认随机抽样，显示批次和轮次进度，全量判分后可开启下一轮。[验收记录](../openspec/changes/archive/2026-12-09-sample-bird-evaluation-by-round/verification.md) |

第一阶段的浏览 API、稳定批次 ID 和共享报告投影是第二阶段的输入。第三阶段复用第二阶段的宿主登记和批次执行器。第五阶段在第四阶段的共享快照验证完成后交付，轮次绑定快照版本。归档各阶段时更新本表及下游变更中受影响的链接。每个阶段完成后按实际执行记录验收与勾选任务，发布状态、口径和运行规则最终由主规格维护。

## 当前基线

- [BIRD 现行规格](../openspec/specs/bird-offline-evaluation/spec.md) 管理离线评分、受限单题、批次记录和续跑、重评与静态报告。真实 DSH 版本及安装、启动、CLI 和容器命令见 [README](../README.md)。
- 三阶段的既有证据依次为[离线评分](../openspec/changes/archive/2026-12-08-add-bird-offline-evaluation/verification.md)、[受限单题](../openspec/changes/archive/2026-12-08-run-single-bird-headless/verification.md)和[跨库两题续跑、重评与 Dashboard](../openspec/changes/archive/2026-12-08-run-bird-batches/verification.md)。批次归档记录了真实数据下两题共用的磁盘规模、模型用量和验收镜像来源。
- 单题及批次归档后的 [SQL 发布前验证变更](../openspec/changes/archive/2026-12-08-verify-semantic-eval-answers/design.md) 更新了指令和验证要求。实现需以现行规格与代码为准。相容旧记录可原位浏览。续跑仍需匹配创建时的运行契约。
- 普通数据源用于交互式只读查询，继续遵守 [SQLite 数据源规格](../openspec/specs/sqlite-data-source/spec.md)。BIRD 在稳定快照上比较完整结果，遵守 [完整结果 EX 规格](../openspec/specs/bird-offline-evaluation/spec.md#requirement-full-bird-execution-accuracy)。评测页沿用工作台导航和主题，详情参考静态 Dashboard。本功能属现有 BIRD 评测入口延伸。Myceloom 对照验收适用于迁移批次。见[全页交付路线](workbench-visual-roadmap.md)。

## 实现会话启动说明

**第二阶段**

> 在 dsh-data-semantic 实现 `control-bird-evaluation-from-workbench`。先运行 `openspec list --json` 和 `openspec validate control-bird-evaluation-from-workbench --strict`，核对第一阶段交付和主规格后读第二阶段全部文档。按 tasks.md 复用现有批次执行与评分，按 acceptance.md 验收并发、题间暂停、宿主重启和离线重评。先用合成模型跑锁版 DSH Web 与受限容器场景，实际模型调用按该阶段用户给定的授权和配置执行。
