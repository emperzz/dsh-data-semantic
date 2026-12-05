# 联合建档验收

2026-12-04 在 Windows Edge 158.0.4370.61 上对照 Myceloom `d0d8346` 与 DSH `0.2.2-rc.5`。两侧使用独立的临时知识目录、相同的合成资产和依赖定义、浅色主题、1440 × 900 视口和 Asia/Shanghai 时区。

| 场景 | Myceloom | DSH |
| --- | --- | --- |
| 审阅 `analytics.returns`，建新字段并复用 `order_id` | [纯字段包](evidence/myceloom-field-only.png) | [纯字段包](evidence/dsh-field-only.png) |
| 审阅 `analytics.shipments`，建字段和「发货总数」，复用「订单总数」 | [字段加指标包](evidence/myceloom-field-and-metric.png) | [字段加指标包](evidence/dsh-field-and-metric.png) |
| 修改「订单总数」说明，核对变化后继续 | [依赖变化与确认](evidence/myceloom-changed-dependency.png) | [依赖差异](evidence/dsh-changed-dependency.png) · [批准前确认](evidence/dsh-changed-dependency-confirmation.png) · [展开当前定义](evidence/dsh-current-dependency-definition.png) |
| 在原记录查批准结果 | [已通过的原记录](evidence/myceloom-settled.png) | [原记录和成员结算](evidence/dsh-settled.png) |
| `analytics.manifests` 的字段和指标落盘后中断，继续发布资产 | [待恢复](evidence/myceloom-recovery.png) | [待恢复和成员进度](evidence/dsh-recovery.png) |

Myceloom 使用锁版的原生提案服务和变更页。DSH 从同一个原生会话分别调用联合建档和单资产创建工具，在「变更」打开提案、批准并回到来源会话。单资产结果保留普通创建记录结构。批准联合包后，从资产历史回到同一个提案。DSH 在 390 × 850 视口用键盘重新打开并核对已批准的包。[窄屏记录](evidence/dsh-narrow-settled.png)

两边都核对资产、粒度、新字段、新指标和复用依赖。DSH 将提交的候选及定义保留在可展开的只读审阅区，把变化的指纹和当时读到的定义放在批准区。Myceloom 的独立确认动作在 DSH 中对应批准区的复选框。DSH 将原决定和成员进度放在同页，方便根据文件路径和状态判断恢复进度。

领域回归覆盖路径占用、依赖缺失、直接及间接定义变化、过期确认、目录校验和独立审批入口拦截。在字段、指标、资产和结算记录发布前分别注入中断，重开目录后核对原审阅、成员内容、路径、已发布字节和单次结算。分歧文件保留原样，其他受管目录写入在待恢复期间被目录校验阻止。独立审阅提出的传递依赖遗漏和旧确认在依赖复原后仍能通过的问题均已修复并加入回归。

完整的 `npm test` 通过 155 项，使用 Edge 运行的 `npm run test:browser` 通过 13 项。构建、类型检查、Schema 校验和 OpenSpec 严格校验均通过。

## 复验路径

- `node --test tests/asset-dependency-import.test.mjs tests/host.test.mjs` 验证领域、工具和所有者审阅接口。
- `tests/asset-dependency-import.browser.mjs` 随 README 的浏览器验收命令运行。设置 `SEMANTIC_IMPORT_EVIDENCE_DIR` 可保存 DSH 截图。
- `openspec validate asset-dependency-import --type spec --strict` 校验归档后的现行规格。宿主安装、构建和验收命令见 [README](../../../../README.md)。
