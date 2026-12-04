# 扩展资产更新审阅验收

2026-12-04 在 Windows 上使用 Edge `158.0.4370.61` 对照 Myceloom `d0d8346` 和锁版 DSH `0.2.2-rc.5`。两端采用浅色主题、1440 × 900 视口、Asia/Shanghai 时区和隔离的合成目录。资产 `analytics.orders` 的 `id` 列绑定逻辑字段 `order_id`，提案证据为 `orders.sql#L1`。

| 审阅状态 | Myceloom | DSH |
| --- | --- | --- |
| 打开原定向列提案 | [变更摘要、校验与决定](evidence/myceloom-original.png) | [来源证据、差异和原候选](evidence/dsh-original.png) |
| 修改候选的列说明 | [结构表单和校验](evidence/myceloom-candidate.png) | [资产分区表单](evidence/dsh-candidate.png) |
| 检查同列冲突 | [当前、原值和提议值](evidence/myceloom-column-conflict.png) | [三组值及实例路径](evidence/dsh-column-conflict.png) |
| 对冲突提案打开拒绝决定 | [驳回确认](evidence/myceloom-decision.png) | [拒绝确认](evidence/dsh-decision.png) |
| 回查编辑后批准 | [生效记录及只读表单](evidence/myceloom-approved-with-edits.png) | [审阅身份、决定和实际差异](evidence/dsh-approved-with-edits.png) |

两端均将理由、证据和决定放在候选之前。DSH 在统一变更详情保留分区差异和检查侧栏，按需展开模型分区表单。点击冲突路径可打开相应结构分区并聚焦列属性。Myceloom 的合成记录通过隔离目录加载，DSH 提案经原生会话调用工具提交，详情可返回同一个会话。[布局和决定适配](design.md#decisions)

## 操作结果

- 首次提交后，由人工补充资产展示名。打开提案时预检通过。审阅者将候选列说明从 `DDL notes` 改为 `Reviewed notes`。登记另一个逻辑字段后，确认批准返回[预检过期](evidence/dsh-stale-preflight.png)。重新预检并批准后，实际前后像保留人工补充的展示名，原提案与证据可查。
- 将发布后待结算的记录重新打开，通过「继续批准」复用首次决定和快照。另有物理磁盘中断回归，在资产已发布、审计还未结算时结束子进程，再验证原审阅身份和单次结算。
- 从同一个 DSH 会话再次提交定向列更新。并发改动目标属性后，诊断显示 `Reviewed notes`、`Concurrent notes` 和 `Second DDL notes`，批准不可用。定位到 `/columns/0/notes` 后，从实时资产编辑替代提案。原记录显示[已替代](evidence/dsh-superseded.png)，关联记录撤回后显示[已撤回](evidence/dsh-withdrawn.png)，并保留撤回原因和原案链接。
- 普通完整基线提案遇到任何资产变化均停止批准，仍可拒绝并从源会话重提。关联目录校验覆盖字段绑定和待审、结算、撤回与替代记录。

## 独立审阅

独立审阅复现了旧的定向列草稿覆盖并发无关改动、无差异替代使原案失去待审资格，以及服务器拒绝后前端仍保留旧预检依据的问题。当前预检比较编辑时的定向列投影，替代校验有效差异，决定失败后页面要求重新预检。列冲突保留阻断语义，可从冲突定位到列，再进入显式替代流程。[验收场景](specs/extended-asset-update-review/spec.md)

## 验证结果

通过 131 项 Node 回归、11 项锁版 DSH 浏览器回归、Myceloom 锁版页面验收、TypeScript 类型检查、构建、契约样例、合成目录校验及 Git 差异检查。本变更通过 OpenSpec 严格校验。[项目验证说明](../../../../README.md#验证)

已同步[普通资产更新规格](../../../specs/asset-update-review/spec.md)和[扩展资产更新审阅规格](../../../specs/extended-asset-update-review/spec.md)。
