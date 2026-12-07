# 指标发现验收

2026-12-07 对照 Myceloom `d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91` 和 DSH `0.2.2-rc.5`。两端分别使用 Chromium `149.0.0.0` 和 Edge `158.0.4370.61`，在浅色主题和 1440 × 900 视口操作。独立合成目录共用品牌、城市、原子成交量、单条件派生指标、复合占比和 `analytics.sales.brand_share` 结果列。

| 场景 | Myceloom | DSH |
| --- | --- | --- |
| 留空名称时发现同口径 | [编辑顶部提示](evidence/myceloom-equivalent.png) | [提示、已有指标 ID 和打开入口](evidence/dsh-equivalent.png) |
| 品牌换为银河后无可证明匹配 | [保留当前表达式](evidence/myceloom-empty.png) | [保留当前口径并显示空态](evidence/dsh-empty.png) |
| 延迟星河条件的匹配响应，先完成新品牌的查询 | [返回旧响应后仍显示新品牌](evidence/myceloom-stale.png) | [返回旧响应后未恢复原命中](evidence/dsh-stale.png) |
| 从手填品牌和城市转换为上级继承 | [共同父级建议](evidence/myceloom-parent-suggestion.png) · [绑定后](evidence/myceloom-parent-bound.png) | [确认预览](evidence/dsh-parent-confirmation.png) · [绑定后](evidence/dsh-parent-bound.png) |
| 保存并回查派生定义 | [目录中已保存的双父指标](evidence/myceloom-saved.png) | [保存后的指标历史](evidence/dsh-saved.png) |
| 查看占比的两条公式路径和结果列 | [结构树](evidence/myceloom-structure.png) | [公式输入、父级路径和物理结果列](evidence/dsh-structure.png) |
| 来源缺失或成环时查看其余分支 | [缺失来源](evidence/myceloom-broken-edge.png) · [循环诊断](evidence/myceloom-cycle.png) | [缺失来源](evidence/dsh-broken-edge.png) · [循环路径](evidence/dsh-cycle.png) |

两端都按来源、表达式、继承、本层条件、上级建议的次序操作。DSH 在现有全页工作台中保留宿主侧栏、检查区和会话。绑定前增加一处确认区，页面显示继承内容和将继续编辑的本层条件。结构树用路径标识来源和公式位置，推断归属在详情内单列。人工保存或审批仍走各自已有入口。[设计与适配](design.md)

锁版 DSH 的原生会话经合成模型调用 `match_metric`，回执包含与工作台相同的已发布指标 ID。HTTP 与工具的结构化回执也以同一请求逐项比较，覆盖无匹配、未完成草稿、目录诊断和只读权限。编辑器中打开已有指标后返回，原筛选仍在。确认绑定前更新父指标条件会使预览失效，重新校验后才能绑定。有效口径预览覆盖窗口指标的分区和排序。[宿主用例](../../../../tests/host.test.mjs) · [锁版浏览器用例](../../../../tests/metric-discovery.browser.mjs)

保存前并发创建等价口径会收到现有目录校验错误，原名称、两个父级和本层城市值保留。打开抢先发布的指标再返回草稿，将城市从北京改为杭州后保存并回查历史。再次读取上级指标会更新口径推断，同时保留已写入的直接引用。公式引用继续阻止删除，被引用指标缺失或成环时其余分支可独立查看。[并发保存冲突](evidence/dsh-save-conflict.png) · [实际使用关系](evidence/dsh-direct-use.png) · [领域回归](../../../../tests/metric-discovery.test.mjs)

浏览器用例设置 `SEMANTIC_METRIC_EVIDENCE_DIR` 可以重新生成 DSH 截图。[项目验证命令](../../../../README.md#验证)

187 项 Node 回归通过，覆盖指标契约、目录判重、人工保存、提案审批和恢复。Windows 使用规范化的临时目录路径，以便血缘恢复夹具命中预定文件。锁版版本和装配、构建、类型检查、知识契约、OpenSpec 严格校验及 Git 差异检查通过。

锁版浏览器全量运行共 19 项，16 项通过，包含指标发现和原生会话提交指标创建、更新及人工审批。3 项超时中，资产依赖导入和编辑后刷新资产提案各自定向复跑通过。原生会话归档用例在当前代码和未应用此变更的基线 `500717d` 都于清除当前会话状态时超时，发生在调用工作台「询问助手」之前。[原生会话回归](../../../../tests/assistant-object-context.browser.mjs)
