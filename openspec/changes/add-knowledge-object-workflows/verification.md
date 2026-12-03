# 知识对象工作流验收

2026-12-03 使用 Windows Edge `158.0.4370.45` 对照 Myceloom `d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91` 和 DSH `0.2.2-rc.5`。两个实例使用独立合成目录、浅色主题、1440 × 900 视口和 Asia/Shanghai 时区。[宿主启动与验证命令](../../../README.md#验证)

## 页面和操作

| 对象与状态 | Myceloom | DSH |
| --- | --- | --- |
| 字段目录及详情，`order_state` 的别名、类型和资产引用 | [选中行与摘要](evidence/myceloom-field-catalog.png) | [选中行、枚举与资产用法](evidence/dsh-field-catalog.png) |
| 字段表单，枚举代码 `P` 与标签 | [枚举编辑区](evidence/myceloom-field-editor-enum.png) | [枚举编辑区与校验](evidence/dsh-field-editor.png) |
| 字段待审更新与人工维护历史 | [带 DDL 证据的待审详情](evidence/myceloom-field-change.png) | [同类待审详情](evidence/dsh-field-proposal.png) · [人工更新](evidence/dsh-field-change.png) |
| 领域知识目录及详情，「结算流程」的状态、业务域与关联 | [选中行与内容](evidence/myceloom-domain-catalog.png) | [选中行与内容](evidence/dsh-domain-catalog.png) |
| 领域卡正文与关联编辑 | [Markdown 和关联卡编辑区](evidence/myceloom-domain-editor-related.png) | [Markdown、关联结构与校验](evidence/dsh-domain-editor.png) |
| 领域卡待审更新与人工维护历史 | [带文档证据的待审详情](evidence/myceloom-domain-change.png) | [可打开来源会话的待审详情](evidence/dsh-domain-proposal.png) · [人工更新](evidence/dsh-domain-change.png) |
| 独立指标目录及详情，「订单总数」的类型和计算口径 | [选中行与指标摘要](evidence/myceloom-metric-catalog.png) | [选中行与指标摘要](evidence/dsh-metric-catalog.png) |
| 独立指标表单，原子指标 `COUNT(*)` | [计算口径编辑区](evidence/myceloom-metric-editor.png) | [计算口径、表达式预览与校验](evidence/dsh-metric-editor.png) |
| 独立指标人工维护历史 | [已生效记录](evidence/myceloom-metric-change.png) | [已保存记录](evidence/dsh-metric-change.png) |

字段使用别名 `status_code`，并绑定 `commerce.orders.state`。领域卡使用业务域 `commerce`、标签 `billing` 和关联卡「订单支付」，正文记录「订单支付后结算」。Myceloom 的待审记录由本地提案 API 创建。DSH 由锁版宿主的原生会话通过合成模型响应调用提案工具，审阅页可以定位差异并返回原会话。

两端都从目录行进入上下文详情，再进入对象专用表单和统一变更详情。DSH 的对象导航处在原生侧栏内侧，编辑和审阅在现有工作台的检查区显示校验、只读候选及 YAML。删除和改名由路线图下一批交付。资产依赖包的指标历史沿原资产变更入口显示发布快照，C4 提案继续提供审批。

## 结果

- 字段可按别名搜索，修改枚举后保留资产引用，重名写入被拒绝。会话可提交字段创建与更新，经审阅批准后从目录和历史读到结果。
- 领域卡可查看和修改正文及关联。批准会检查关联卡和完整基线。原提案遇到人工先行更新时可由所有者拒绝，回到同一来源会话重提。
- 指标人工维护使用 3.0 契约。表单显示计算口径，缺失依赖诊断可定位到输入。宿主测试验证资产包历史与独立 C4 提案可分别回查。
- 领域回归分别在文档发布前后中断审批及人工编辑，重试复用原记录、决定与完整快照。竞争写入及通用入口覆盖受管记录的尝试被拒绝。变更契约、锁与恢复增量已独立审阅。
