# 批量提案与自动审批验收

2026-12-04 使用 Windows 上的 Edge `158.0.4370.61`，在浅色、1440 × 900、Asia/Shanghai 时区下对照 Myceloom `d0d8346` 与锁版 DSH `0.2.2-rc.5`。两边使用隔离目录和合成资产。混合批次结果包括 `analytics.orders` 自动生效、`analytics.outside` 待审、`analytics.blocked` 已有开放提案，以及描述过短的无效条目。

| 操作和状态 | Myceloom | DSH |
| --- | --- | --- |
| 查阅批量汇总及逐项结果 | [原生批次组件](evidence/myceloom-mixed-batch.png) | [汇总、四个条目与可用重试](evidence/dsh-mixed-batch.png) |
| 打开默认关闭的策略设置 | [工作台设置](evidence/myceloom-policy-disabled.png) | [自动审批设置](evidence/dsh-policy-disabled.png) |
| 保存启用 | [已保存及重启提示](evidence/myceloom-policy-enabled.png) | [立即生效、具体资产、允许维度与版本](evidence/dsh-policy-enabled.png) |
| 回查自动决定 | [自动通过状态](evidence/myceloom-automatic-decision.png) | [实际差异及决定时的所有者策略](evidence/dsh-automatic-decision.png) |

Myceloom 的设置和审阅截图来自锁版源码构建的 `/settings` 和合成记录的真实变更页。批次截图在同视口运行锁版原生 `ProposalToolView`，以合成工具回执提供相同的混合状态。DSH 的回执由原生会话实际调用工具生成，可在「变更 → 批量提案」回查。工作台沿用批次标题、状态计数、逐项列表和明确的失败诊断。所有者设置增加明确的操作、资产和维度范围，保存即生效。批次项可打开已受理的变更，失败项显示按条目重试，待恢复项使用原审阅的继续批准入口。[适配选择](design.md#decisions)

## 操作结果

- 默认关闭时，助手提交的有效更新保持待审。启用允许 `analytics.orders` 和 `analytics.recover` 的描述更新后，范围内的普通更新自动发布，越界更新仍待审。原决定和当前策略分别可查。
- 混合批次只受理有效项。解决开放提案冲突后，从批次重试原条目，只生成一条待审记录。永久校验错误保留定位诊断。[条目重试结果](evidence/dsh-retried-item.png)
- 自动批准写入意图后、发布资产前中断时，批次显示待恢复。停用后提交的更新因已有待结算记录受到目录校验阻断。确认继续原批准后，首次审阅与前后像完整保留；重试新条目时按已停用的策略进入待审。[待恢复批次](evidence/dsh-recovery-batch.png) · [停用后待审](evidence/dsh-policy-stopped-result.png)
- 从自动决定详情返回同一个 DSH 原生会话，再回到批次。760 × 900 视口下用键盘在设置和批次之间切换，条目状态及详情入口可用。[窄屏键盘焦点](evidence/dsh-narrow-batch.png)
- 领域回归分别在批次提案发布后写入回执前、自动批准发布资产前和发布资产后结束子进程。重放沿用原变更 ID，恢复只结算一次。实际宿主连接回归验证访客无法读写策略或访问批次，助手传入的审批字段被拒绝。开启策略时，单项和批量 C4 指标均需人工审阅。

## 独立审阅

独立审阅复现了目录可修复诊断被误标为永久失败、JSON 数值重放不一致，以及并发刷新期间较新的回执与较旧的变更列表不一致。当前实现补齐可重试分类，在比较前统一 JSON 语义，并按回执、变更记录的发布顺序读取。审阅另外核对了 DSH 的所有者分派、目录写锁和原决定恢复。

## 验证结果

139 项 Node 回归、12 项锁版 DSH 浏览器回归、OpenSpec 严格校验、五类知识契约与样例校验、合成目录校验、类型检查、构建和 Git 差异检查均通过。另以含来源会话与窄屏键盘步骤的浏览器专项复验本批功能。[项目验证说明](../../../../README.md#验证)
