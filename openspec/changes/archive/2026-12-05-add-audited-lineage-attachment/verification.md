# 血缘挂载验收

2026-12-05 在 Windows Edge 158.0.4370.61 上对照 Myceloom `d0d8346` 与 DSH `0.2.2-rc.5`。使用独立的临时知识目录、浅色主题、1440 × 900 视口和 Asia/Shanghai 时区。两侧合成数据均使用 `analytics.orders`，以及通过 `/upstream/0/locator` 引用它的 `analytics.returns` 和 `analytics.shipments`。

| 场景 | Myceloom | DSH |
| --- | --- | --- |
| 找到挂载入口并核对已有引用 | [新建资产的保存入口](evidence/myceloom-entry.png) · [下游血缘区的物理定位](evidence/myceloom-locator.png) | [资产详情的血缘入口](evidence/dsh-entry.png) · [候选下游](evidence/dsh-candidates.png) |
| 确认替换两个下游引用 | [创建并挂载确认](evidence/myceloom-confirmation.png) | [选择后的确认](evidence/dsh-confirmation.png) |
| 从下游历史核对实际修改 | [下游变更历史](evidence/myceloom-history.png) | [原挂载记录与完整前后像](evidence/dsh-history.png) |
| 第一个下游已发布，第二个待发布 | 参考页为上行的资产变更历史，恢复由目录日志处理 | [待恢复及成员状态](evidence/dsh-pending.png) |
| 第二个下游出现分歧，恢复后继续 | 参考页为上行的资产变更历史，分歧由目录日志诊断 | [分歧位置](evidence/dsh-divergence.png) · [续做后的原记录](evidence/dsh-recovered.png) |

Myceloom 从新建资产的保存入口打开居中的确认框，用列表显示下游与字段路径。DSH 从已建档资产的详情触发，沿用集中确认及逐行引用展示，并增加显式选择、文件名和前后引用路径。两侧均在下游资产的历史回查修改。DSH 的统一变更页在同一记录展示成员快照、分歧和续做入口。

锁版 DSH 测试从原生侧栏进入工作台并折叠会话。预览后改写上游说明，旧确认被拒绝，重新读取并确认后从下游历史查到原记录。另一组数据在第一个成员已发布后注入第二个成员写入失败，从下游历史核对状态。外部改写第二个成员的 `/description` 后，页面定位分歧并停用继续结算。恢复原文件后，沿用首次确认完成结算，已发布成员的字节保持一致。用键盘在 390 × 850 视口重新打开记录，原生会话 ID 一致。[窄屏历史](evidence/dsh-narrow-history.png)

领域与宿主回归覆盖过期预览、歧义、重复选择、整组图校验、分次处理定位、文件原位替换、历史沿改名和删除追溯、维护预览保护，以及所有者授权。独立审阅发现的投影复核窗口、同字节文件替换、不同上游的待处理定位互相阻断，以及中断后的维护预览缺口均有回归覆盖。

`npm test` 通过 165 项，使用 Edge 的 `npm run test:browser` 通过 14 项。构建、类型检查、Schema 校验和 OpenSpec 严格校验均通过。

浏览器复验脚本为 [audited-lineage-attachment.browser.mjs](../../../../tests/audited-lineage-attachment.browser.mjs)。按 [README](../../../../README.md) 的浏览器验收命令运行，设置 `SEMANTIC_LINEAGE_EVIDENCE_DIR` 可另存 DSH 截图。
