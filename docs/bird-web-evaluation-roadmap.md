# BIRD Web 评测工作台开发交接

这里记录 DSH「语义工作台 → 评测」的分阶段交付。续做时先读 [AGENTS.md](../AGENTS.md)，在仓库根目录运行 `openspec list --json`，再进入该阶段的文档。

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
