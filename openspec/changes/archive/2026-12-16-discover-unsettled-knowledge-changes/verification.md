# 第一阶段 P2 验收记录

2026-12-16，在 Windows、Node.js 24.13.1 和锁定的 DSH 0.2.2-rc.5 上验收。基线为 `7c66458`。仅用临时目录、独立实例、合成知识与本机回环地址上的合成模型端点。

## 从新会话复现

[资产审批中断夹具](../../../../tests/asset-creation-review.test.mjs)让子进程在两个边界退出。改动前，另一会话按资产 ID 查询时，写入前搜索为空，详情返回 KNOWLEDGE_NOT_FOUND。写入后、结算前可读到完整资产。两者默认待审列表均为空，传 status 被拒绝，落盘结果没有变更提示。

修复后两种情形均能从对象反查原变更，核对来源会话、批准快照与 CHANGE_NOT_SETTLED。重复查询前后逐文件比对目录内容，包括审计和遗留锁。另行测试重复提交被原保护拒绝，原变更仍只有一条。所有者沿原决定恢复后，列表不再命中，知识回执不再提示。

[锁版 DSH 跨会话流程](../../../../tests/assistant-knowledge-discovery.browser.mjs)从原生会话提交，真实中断审批后新建 Semantic 会话。首次查询只传资产类型、目标和 open。后续详情请求从列表回执提取 ID。测试核对来源会话、实际对象、页面上的待结算提示与审计字节，并在所有者恢复后从新会话重查。工具顺序由本地脚本指定，验证宿主协议和回执，未评价真实模型自主判断。

## 关键反例与审阅

- [分页与损坏检测](../../../../tests/semantic-table-maintenance.test.mjs)覆盖 55 条筛选结果，同时间稳定排序、首 50 条全待审、最后一条才是 applying、页间改动及无效游标。多结果与字段批量的变更目录读取次数由[宿主用例](../../../../tests/host.test.mjs)核对。
- [联合建档](../../../../tests/asset-dependency-import.test.mjs)覆盖部分落盘、移除的字段和指标、仅引用的依赖及冲突。[血缘](../../../../tests/audited-lineage-attachment.test.mjs)按上下游命中，未挂载成员原有的定位错误仍可见。字段、领域卡和指标的批准与人工操作见[中断矩阵](../../../../tests/knowledge-object-workflows.test.mjs)。
- 独立审阅发现[指标匹配](../../../../tests/metric-discovery.test.mjs)遗漏继承筛选及原子计算字段，[删除过渡](../../../../tests/reference-safe-maintenance.test.mjs)可能掩盖外部改到删除之后的批准时间。两项均先复现再修复，复用已有依赖图与历史时间顺序，并修订搜索卡片标题。独立复核通过，另跑 4 条定向用例，耗时 5.1 秒。
- 早期定向运行中，领域卡人工编辑在发布前中断的用例有一次在恢复结束释放临时锁时返回 STORAGE_COMMITTED_LOCK（ENOENT）。同组复跑 28 项、两轮完整存储组均通过，未确认偶发原因，未改锁或恢复路径。

## 最终检查

按[仓库验证入口](../../../../README.md#验证)执行。耗时为各命令的墙钟时间，部分命令并行，快测与核心组有重复。

| 范围 | 结果 | 耗时 |
| --- | --- | --- |
| TypeScript | 通过 | 23.6 秒 |
| 插件与全页构建 | 通过 | 6.9 秒 |
| 快测 | 87 通过 | 16.4 秒 |
| 核心 | 89 通过 | 37.0 秒 |
| 存储与审批 | 161 通过 | 55.1 秒 |
| 宿主 | 23 通过 | 78.7 秒 |
| Chrome 定向浏览器 | 9 通过 | 298.2 秒 |
| 加强后的跨会话浏览器单文件 | 1 通过 | 67.5 秒 |
| OpenSpec 全部严格校验 | 26 份现行规格与本变更通过 | 4.6 秒 |

浏览器覆盖 `assistant-knowledge-discovery`、`semantic-agent-preset`、`semantic-table-maintenance`、`semantic-knowledge-modeling`、`managed-skills`、`metric-discovery`、`asset-dependency-import`、`audited-lineage-attachment`、`document-maintenance`。九文件运行中，跨会话用例先完成。检查截图时发现中断前已打开的审阅页仍显示旧状态，随后只加强该用例，刷新页面并通过所有者的「继续批准」和「确认批准」操作恢复。单文件复跑验证新会话的开放查询归零、详情提示消失，原记录仅状态变为 applied。该调整也经独立复核。

以上用例均无失败、跳过或取消。未运行其他浏览器文件、完整 test:all、BIRD 执行与容器、整轮规模或真实模型自主验收。查询不加锁，多次工具调用之间文件可能变化，遇到失效游标须重新查询。
