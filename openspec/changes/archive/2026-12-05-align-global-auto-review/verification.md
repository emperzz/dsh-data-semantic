# 全局自动审批验收

2026-12-05 使用 Windows Edge 158.0.4370.61、锁版 DSH 0.2.2-rc.5 和隔离的合成目录验收。设置和审阅证据为浅色、1440 × 900、Asia/Shanghai，键盘操作另在 760 × 900 复验。Myceloom 参考使用同版本基线和视口的既有截图。[Myceloom 基准说明](../../archive/2026-12-04-add-batch-proposals-and-auto-review/verification.md)

| 操作 | Myceloom d0d8346 | DSH |
| --- | --- | --- |
| 查看关闭状态 | [工作台设置](../../archive/2026-12-04-add-batch-proposals-and-auto-review/evidence/myceloom-policy-disabled.png) | [变更页的自动审批设置](evidence/dsh-policy-disabled.png) |
| 保存启用 | [保存与重启提示](../../archive/2026-12-04-add-batch-proposals-and-auto-review/evidence/myceloom-policy-enabled.png) | [单开关、即刻生效、策略版本](evidence/dsh-policy-enabled.png) |
| 查阅混合批次 | [原生工具组件](../../archive/2026-12-04-add-batch-proposals-and-auto-review/evidence/myceloom-mixed-batch.png) | [创建和更新自动应用、逐项诊断](evidence/dsh-mixed-batch.png) |
| 追溯自动决定 | [自动通过记录](../../archive/2026-12-04-add-batch-proposals-and-auto-review/evidence/myceloom-automatic-decision.png) | [新资产](evidence/dsh-automatic-creation.png) · [更新](evidence/dsh-automatic-decision.png) |

工作台沿用变更入口和保存即生效的流程。设置按当前状态、开关和保存反馈呈现，变更详情显示所有者策略、发布差异和同一来源会话。

- 停用前后提交合成提案，并在自动审阅决定写入后中断发布。停用后沿用原决定恢复，之后重试的新提案进入待审。[恢复批次](evidence/dsh-recovery-batch.png) · [停用后待审](evidence/dsh-policy-stopped-result.png)
- 批次保留无效条目的诊断与可重试条目的入口。解除已有提案造成的冲突后，重试按当前策略自动应用。窄屏下可用键盘进入批次和设置。[重试](evidence/dsh-retried-item.png) · [窄屏](evidence/dsh-narrow-batch.png)
- 领域和宿主回归核对旧策略关闭、并发版本、访客权限、伪造审批拒绝、单条和批次受理、无实际变化的更新、定向列更新、停用后的原决定恢复以及缺少策略授权的创建意图拒绝恢复。联合建档回归在成员分步发布时中断，确认续做沿用原批准和成员快照，只结算一次。

最终通过 170 项项目测试、3 项锁版浏览器测试、类型检查、契约和示例校验及 OpenSpec 严格校验。独立审阅发现的同值更新与恢复授权问题已用回归覆盖。Windows 沙箱拒绝创建测试 profile 的 junction，涉及启动器的验收在允许创建 junction 的环境中通过。
