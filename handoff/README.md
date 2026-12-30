# 2026-12-30 评测交接

本次快照来自两个独立的本机实例。先按[跨主机续测](../README.md#跨主机续测)在新检出中恢复。[恢复程序](restore.mjs)只接受同一提交的[交接包](evaluation.json.zst)。拉取代码不会同步本机实例。已有同名实例时，保留原目录，另用新检出。

## 先修复，再继续 BIRD Goal

1. 恢复后保持目标暂停。打开 BIRD Dev 维护主会话 `session-477b3f20-c50e-4f82-803f-baebcb2d63a4`，核对 Goal `goal-903b7d92-4a6e-4d3b-a81c-62eb1077e95a` 为 `paused`，修订号 2。任务是重新阅读补全后的表文档，逐库核对知识缺漏和不一致。以原会话中的完整目标和权限为准。
2. 交接快照生成后已实施 [keep-evaluation-responsive-during-maintenance](../openspec/changes/archive/2026-12-30-keep-evaluation-responsive-during-maintenance/proposal.md)。续做前核对[隔离验收记录](../openspec/changes/archive/2026-12-30-keep-evaluation-responsive-during-maintenance/verification.md)，确认运行的是包含修复的构建。
3. 需要加载修复时，先正常停止空闲的评测环境，按[本地开发](../README.md#本地开发)重新构建并重启正式宿主，再重新进入 BIRD。仅重启正式页不会替换仍在运行的独立评测进程。
4. 在 BIRD 实例单独配置原维护模型 `minimax-cn / MiniMax-M4`，确认原会话模型和[维护授权](../docs/evaluation.md#在评测环境维护知识)。源机启用了自动审批，恢复后默认关闭。需要对照自动审批负载时由所有者显式启用。先看最后一轮记录，确认没有在途子助手和未处理结果，再由用户在**原会话**执行 `/goal resume`，该操作会继续调用模型。
5. 续做时重新核对已有知识、审批和批次，使用新机的数据库标识与证据。暂停前的 `doc-refresh-cards-thrombosis-1` 和 `doc-refresh-community-1` 已分别应用 45 和 6 条，无需整批重交。暂停记录后曾有子助手结束通知触发后续回合，源机已取消，主会话最后一条记录为序号 454 的 `turn/end`。观察后续维护时能否刷新、重新进入并打开原会话，区分工具总耗时及页面响应时间。

## 恢复核对清单

| 项目 | BIRD Dev | KaggleDBQA |
| --- | ---: | ---: |
| 已发布知识 | 679 | 280 |
| 资产 / 字段 / 指标 / 领域卡 | 75 / 587 / 6 / 11 | 17 / 164 / 74 / 25 |
| 已应用变更 / 提案批次 | 294 / 27 | 182 / 34 |
| 工作区顶层 / 子会话 / 归档会话 | 7 / 22 / 399 | 5 / 14 / 679 |
| 原生会话事件数 | 27,655 | 45,650 |
| 维护集 / 留出集（均按全题集的 70% 维护比例划分） | 1,074 / 460 | 191 / 81 |
| 已分配题数 / 总题数 | 200 / 1,534 | 272 / 272 |
| 题单批次 / 策略执行 | 1 / 2 | 3 / 7 |
| A / B / C 已评分 | 199 / 200 / 未创建 | 271 / 271 / 100 |
| 评分合计 / 复核文件 | 399 / 0 | 642 / 299 |

[查看评测批次](../docs/evaluation.md#在工作台浏览评测批次)时，BIRD 分配标识为 `331a7c99-6735-4431-b283-cd1f03a74c07`，KaggleDBQA 为 `074cddb3-6c2f-497b-9d9e-7fe5d7254fb6`。BIRD 的 A、KaggleDBQA 的 A 和 B 各缺第 171 题评分，保留源端状态及尝试。KaggleDBQA 的 C 只在首批执行。复核文件数不代表独立题数或成功数。未补答或重评。

查看历史无需模型。两套评测均登记了 `minimax-cn / MiniMax-M3.1-Flash`，与上述维护 Goal 的模型用途不同。继续答题前按[工作台运行批次](../README.md#从工作台运行批次)配置本机凭据、镜像并预检可执行范围。

## 数据边界

保留知识与审计、提案批次、原生会话和工作区索引、维护划分与授权依据、冻结题单、模型登记、作业与回执、预测、评分、复核以及已有的历史说明资料。导入时从受管资源重建授权工作区和共享快照，并更新本机路径相关的计划和评分标识。历史事件与作业输入中的旧路径仅供追溯。

不含正式工作台、SQLite 文件、数据库快照、初始化备份、缓存、临时预览、进程标记、模型密钥、登录态和自动审批配置。接手机自行提供受管数据、模型配置和运行环境。包中有题目、参考 SQL、模型输出和查询结果片段，不要将包或报告作为维护模型和答题输入。

题目与说明来自 [BIRD Dev](https://bird-bench.github.io/)（2024-06-27）和 [KaggleDBQA](https://github.com/Chia-Hsuan-Lee/KaggleDBQA/tree/ab6325c9b5749f2f3509a1f64299bfa30396e6b0)，随批次整理并附本地评测结果。题目与说明沿用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)，KaggleDBQA 各库来源见 [DATASETS.md](https://github.com/Chia-Hsuan-Lee/KaggleDBQA/blob/ab6325c9b5749f2f3509a1f64299bfa30396e6b0/DATASETS.md)。

历史交接快照请使用当时的同版提交。旧学校与金融实验见 `69e212a` 中的 `docs/semantic-lab-handoff.md`。
