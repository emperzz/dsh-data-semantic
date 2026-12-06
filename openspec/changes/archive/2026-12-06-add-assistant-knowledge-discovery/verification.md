# 助手知识发现验收

2026-12-06 在 Windows Edge `158.0.4370.61` 上对照 Myceloom `d0d8346` 和 DSH `0.2.2-rc.5`。两侧使用隔离目录、本地合成模型、浅色主题、1440 × 900 视口及 Asia/Shanghai 时区。合成资产 `analytics.orders` 的物理列 `physical_order_key` 绑定逻辑字段 `order_id`。字段别名「订单编号」唯一命中，「共享编号」由两个字段共用。拟创建的资产为 `analytics.order_items`。

| 场景 | Myceloom 原生会话 | DSH 原生会话 |
| --- | --- | --- |
| 按逻辑字段别名召回资产和物理列 | [`search_assets` 命中依据](evidence/myceloom-search.png) | [`search_knowledge` 资产和绑定证据](evidence/dsh-search.png) |
| 查询无匹配 | [`search_fields` 空列表](evidence/myceloom-empty.png) | [空结果提示](evidence/dsh-empty.png) |
| 按输入顺序查看唯一命中、歧义和无匹配 | [`search_fields` 查询分组](evidence/myceloom-batch-fields.png) | [条目键与匹配状态](evidence/dsh-batch-fields.png) |
| 预检时缺少字段引用 | [`validate_document` 目录诊断](evidence/myceloom-preflight-error.png) | [错误代码和 `/columns/0/field_id`](evidence/dsh-preflight-error.png) |
| 换成已登记字段后预检通过 | [候选与草稿标识](evidence/myceloom-preflight-passed.png) | [预检通过及可选候选](evidence/dsh-preflight-passed.png) |

两侧都在右侧原生会话内展开已完成轮次和工具卡片，核对输入与输出。DSH 使用宿主的工具分组和卡片，在结构化回执前显示中文结果摘要。字段批次按条目键报告匹配状态，预检通过后通过现有提交工具发起提案。适配选择见[设计](design.md#decisions)。

DSH 浏览器回归覆盖按 ID 读取对象、找不到对象、读取契约、候选预检失败和修正。确认两次预检之后变更列表为空，再提交修正候选。使用待审查询和变更详情工具回读，从工作台「变更」打开提案并核对理由。切到 390 × 850 视口，按 Enter 激活「打开来源会话」，核对会话 ID 与提交时一致。[提案详情](evidence/dsh-review.png) · [窄屏来源会话](evidence/dsh-narrow-session.png)

工具入口回归编译四类独立契约并验证随包样例，覆盖四类创建及更新、顶层维度移除、定向列补丁、无 ID 的字段和领域卡单项创建、同批未发布依赖及正式提交时引用变化。开启自动审批后对比预检前后的文件和记录。已有写锁时仍能完成预检和读取资产更新详情。独立审阅还核对了绑定目录诊断、资产显示名、长 ID 以及整批候选的目标路径占用基线。

验证通过 172 项 Node 回归和 15 项锁版 DSH 浏览器回归。一次默认并发运行中，已有的知识对象导航测试等待原生输入框超时。同一套浏览器测试以四路并发复跑后全部通过。构建、类型检查、Schema 校验、OpenSpec 严格校验和 Git 差异检查通过。DSH 的复验入口为 [浏览器测试](../../../../tests/assistant-knowledge-discovery.browser.mjs)，命令见 [README 验证](../../../../README.md#验证)。设置 `SEMANTIC_DISCOVERY_EVIDENCE_DIR` 可保存 DSH 截图。
