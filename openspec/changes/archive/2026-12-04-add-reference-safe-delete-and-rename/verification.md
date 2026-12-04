# 引用安全删除与资产改名验收

2026-12-04 使用 Windows Edge 158.0.4370.61，在 1440 × 900 视口对照 Myceloom `d0d8346` 和锁定的 DSH `0.2.2-rc.5`。两端使用独立临时目录和同一组样例。字段 `order_id` 绑定在 `analytics.orders` 和 `analytics.daily_orders` 的同名列上。后者在 `/upstream/0/asset_id` 引用前者。

| 操作 | Myceloom | DSH |
| --- | --- | --- |
| 打开资产的维护入口 | [资产编辑](evidence/myceloom-asset-detail.png) | [资产详情](evidence/dsh-asset-detail.png) |
| 尝试删除有下游的资产 | [提交后显示引用](evidence/myceloom-delete-blocked.png) | [预览时显示引用](evidence/dsh-delete-blocked.png) |
| 确认删除下游 | [删除确认](evidence/myceloom-delete-confirmation.png) | [删除确认](evidence/dsh-delete-confirmation.png) |
| 删除完成 | [回到资产目录](evidence/myceloom-after-delete.png) | [统一变更页及删除前像](evidence/dsh-delete-history.png) |
| 将 `analytics.orders` 改名为 `analytics.archived_orders` | [编辑表名](evidence/myceloom-rename-confirmation.png) | [预览新身份](evidence/dsh-rename-confirmation.png) |
| 回查改名 | [资产编辑页内的历史](evidence/myceloom-rename-history.png) | [统一变更页及改名前后像](evidence/dsh-rename-history.png) |

在 DSH 的字段删除结算前停止写入进程。按 README 的异常退出步骤清理空锁后，从统一「变更」打开该字段的[待结算记录](evidence/dsh-delete-applying.png)，选择「继续结算」，确认原删除记录转为「已删除」，目录校验通过。

两端的删除确认都将对象标识和理由放在操作按钮之前，取消与危险按钮分开。DSH 在确认前给出具体阻断路径并禁用确认，可按 Escape 返回详情。改名成功后，DSH 选中新资产，原创建记录和改名记录均能从新资产历史打开。其余适配见[本批设计](design.md)。

领域回归覆盖列绑定、血缘、领域卡关联、指标依赖、开放提案、过期预览和目标占用。中断实验分别停在目标发布前后、源文件删除前后和结算前，核对原操作者、理由、快照和单次结算。恢复拒绝内容相同但文件身份不同的目标。历史用例覆盖同秒连续改名、复用已删资产 ID 和既有仅 ID 前像。独立审阅发现的源文件内容指纹、目标文件身份与路径、开放记录引用及历史生命周期问题已纳入实现。

Node 回归通过 121 项。锁版 DSH 的 9 项既有浏览器回归通过，新增的维护浏览器用例修正筛选器定位后单独复验通过。OpenSpec 严格校验、知识契约校验、类型检查、构建及 Git 差异检查通过。命令见[项目验证说明](../../../../README.md#验证)。

已同步[引用安全删除与资产改名规格](../../../specs/reference-safe-delete-and-rename/spec.md)。
