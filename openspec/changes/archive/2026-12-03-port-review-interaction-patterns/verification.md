# 审阅交互验收

2026-12-03 在 Windows 上使用 Edge `158.0.4370.45` 对照 Myceloom `d0d8346` 与 DSH `0.2.2-rc.5`。两边使用独立的临时目录、浅色主题、1440 × 900 视口和 Asia/Shanghai 时区。DSH 另核对了 390 × 850 下的键盘定位。[宿主及回归入口](../../../../README.md#验证)

## 页面与状态

两端使用同一合成资产 `analytics.orders`。初始列为 `id`、`state` 和 `obsolete`。提案对调前两列，新增 `source_id`，删除 `obsolete`，更新 `id` 说明和资产描述。首次批准前，人工补充了显示名、标签、`id` 说明和 `order_id_copy` 列。重提后用人工编辑产生的新基线批准。

| 状态 | Myceloom | DSH |
| --- | --- | --- |
| 待审 | [分组差异、证据与决定](evidence/myceloom-pending.png) | [分区计数、来源证据与决定](evidence/dsh-pending.png) |
| 定位 | [从 `obsolete` 所在的名称差异进入结构表单](evidence/myceloom-removed-column.png) | [删除项回到 `/columns` 并显示原因](evidence/dsh-removed-column.png) |
| 冲突 | [基线变更提示与重新载入](evidence/myceloom-conflict.png) | [页级诊断、来源证据与拒绝入口](evidence/dsh-conflict.png) |
| 已结算 | [重新打开记录查看结果](evidence/myceloom-settled.png) | [从资产历史打开同一变更，显示发布结果](evidence/dsh-settled.png) |

Myceloom 的参考提案通过本地提案接口提交，页面显示来源会话未知。DSH 通过真实原生会话和合成模型响应调用提案工具，记录可打开该会话。样例多列共用逻辑字段，Myceloom 参考页采用下标比较，截图中的 `obsolete` 显示为列名变动。DSH 以物理列名配对，区分列增删与共有列的相对顺序。两端均有主区差异和上方决定区域，DSH 检查区提供只读内容、审批诊断和原始快照。[布局与审批适配](design.md#decisions)

## 操作与结果

- 在 DSH 从「变更」打开待审提案。语义分区 1 项、结构分区 4 项。选中删除项聚焦列分区，选中 `id` 说明聚焦候选中的 `/columns/1/notes`。在窄屏用键盘定位，并从检查区继续逐项浏览。[窄屏定位](evidence/dsh-narrow-location.png)
- 从资产表单保存一条人工编辑，历史保留完整前后像。仅追加一列时，历史显示该列新增，共有列顺序未变化。重新打开人工记录可继续未完成的保存。
- 旧基线批准失败后，详情保留证据及已填写的意见。取消确认后仍可读冲突并拒绝旧提案，打开来源会话按新基线重提。批准后从资产历史回查实际快照，刷新、宿主重启和继续批准均沿用原记录。
- 资产创建和 C4 指标创建遇到依赖缺失时，审批诊断可定位到当前候选的字段。恢复依赖后可重试。指标更新、拒绝和继续结算从统一变更详情完成。落盘后的结算恢复回归核对候选诊断来源、原记录和磁盘快照。

## 验证结果

- OpenSpec 严格校验、TypeScript 类型检查、构建及 Git 差异检查通过。
- Node 回归 81 项通过，包含追加与重排列、重名列的历史回退、转义路径、审批诊断和中断恢复。
- 锁版 DSH 的 Edge 浏览器回归 6 项通过，覆盖资产目录、资产与指标提案、同会话重提、结算续做、主题及原生侧栏。

## 现行规格

[审阅比较规格](../../../specs/review-comparison/spec.md)
