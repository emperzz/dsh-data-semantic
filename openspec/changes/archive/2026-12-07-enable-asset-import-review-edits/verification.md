# 联合建档审阅修正验收

2026-12-07 对照 Myceloom `d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91` 和 DSH `0.2.2-rc.5`。两端分别使用 Chromium `149.0.0.0` 和 Edge `158.0.4370.61`，以浅色主题和 1440 × 900 视口操作。独立临时目录使用同一组合成退货表、发货表、字段和统计指标。

| 场景 | Myceloom | DSH |
| --- | --- | --- |
| 退货字段改绑已有字段 | [列换绑](evidence/myceloom-edited-field-plan.png) | [纯字段包移出唯一草稿，仍可批准资产](evidence/dsh-edited-field-plan.png) |
| 发货结果列改绑订单总数 | [导入预览](evidence/myceloom-edited-metric-plan.png) | [移出指标草稿，保留新字段](evidence/dsh-edited-metric-plan.png) |
| 确认后更新订单总数定义 | [依赖变更及再次确认](evidence/myceloom-changed-dependency.png) | [重新读取后的确认区](evidence/dsh-changed-dependency-confirmation.png) · [当前指标定义](evidence/dsh-current-dependency-definition.png) |
| 批准后从同一变更回查 | [已生效页面](evidence/myceloom-edited-settled.png) | [编辑后批准](evidence/dsh-edited-settled.png) · [390 × 850 键盘回查](evidence/dsh-edited-narrow-settled.png) |
| 资产发布前中断，按首次决定继续结算 | [锁版联合建档恢复基线](../2026-12-05-add-asset-dependency-import/evidence/myceloom-recovery.png) | [含指标包重启续做](evidence/dsh-edited-recovery.png) · [纯字段包续做](evidence/dsh-edited-field-recovery.png) |

参考样例经 Myceloom 提案服务写入。退货表在结构表单中直接换绑，发货表在导入预览中显示字段、指标及复用对象。DSH 从原生会话提交包，在「变更」详情打开编辑，复用工作台表单和绑定选择器。修正方案在显式预览后并排显示拟新增对象、复用依赖和成员进度，原提交与差异可以展开。依赖变更时，两端都保留编辑并在写入前要求复核。DSH 将确认、诊断和继续结算放在相同的变更详情中。[设计与适配](design.md)

在锁版 DSH 中取消第一次字段换绑，验证原待审记录和目录保持原样，随后重新换绑并批准仅含资产的发布计划。发货包用原会话提交，将结果列换绑到已有指标，并通过表单修正包内字段描述。在已经核对的确认下更新复用指标后，旧确认被拒绝，待审记录保留。再次预览和确认，发布资产及修正后的字段，从资产历史回到同一变更，并能回到发起提案的会话。清单包在表单修改资产展示名和包内指标描述后预览，在资产发布前中断。重启宿主后从原记录继续结算，核对首次决定和已经发布的字节。退款包在仅有字段发布时中断，从工作台继续结算，并核对编辑后的字段快照。[锁版浏览器用例](../../../../tests/asset-dependency-import.browser.mjs)

领域用例覆盖公式链、共享字段、筛选和窗口引用，拒绝改身份、错类型、缺失和循环引用。在复用指标的间接父级变化后，旧确认被拒绝并报告引用位置。恢复用例在意图、字段、指标和资产边界分别中断，核对实际计划、文件分歧和重复续做。独立审阅核对了审批投影、历史兼容性和恢复，复测已发布指标引用未发布草稿时的入口诊断。[领域用例](../../../../tests/asset-dependency-import.test.mjs) · [宿主权限用例](../../../../tests/host.test.mjs)

设置 `SEMANTIC_IMPORT_EVIDENCE_DIR` 可重新生成 DSH 截图。[项目验证命令](../../../../README.md#验证)

构建、类型检查、Schema 正反例、非空合成目录校验、OpenSpec 变更及现行规格的严格校验、Git 差异检查均通过。198 项 Node 回归在规范化 Windows 临时目录路径并将测试文件并发设为 2 后全部通过，覆盖宿主启动、端口冲突、审批权限和原有纯字段包、含指标包及自动审批。

Edge 中的锁版 DSH 定向验收通过。全量浏览器回归在测试文件并发设为 2 后通过 18 项。原生会话归档用例有 1 项超时，发生在等待宿主清除最后一个会话的当前会话 ID 时，与既有基线记录一致。[超时用例](../../../../tests/assistant-object-context.browser.mjs#L189) · [基线记录](../2026-12-07-add-metric-discovery/verification.md)
