# 1B 信息架构验收

2026-12-03 在 Windows 上对照 Myceloom `d0d8346` 的独立快照和本仓库锁定的 DSH `0.2.2-rc.5`。Myceloom 使用该提交的锁文件安装依赖并构建，两端分别使用空白运行目录和同组[合成数据](evidence/fixture.json)。双端截图使用 Edge `158.0.4370.45`，浅色，时区为 Asia/Shanghai。回归命令见[项目验证说明](../../../../README.md#验证)。

| 检查 | 结果 |
| --- | --- |
| `openspec validate align-workbench-information-architecture --strict` | 通过 |
| `npm run typecheck`、`npm run build` | 通过 |
| `npm test` | 77 项通过 |
| 锁版 DSH 的 Edge 浏览器回归 | 5 个场景分别通过。资产更新场景在加入等待第二个原生会话实际渲染的断言后单独复测通过。 |

## 双端对照

| 条件 | Myceloom | DSH |
| --- | --- | --- |
| 1440 × 900，三条待审记录 | [业务导航和待审列表](evidence/myceloom-desktop.png) | [原生入口、业务导航和待审列表](evidence/dsh-desktop.png) |
| 390 × 850，同一组记录 | [窄屏待审列表](evidence/myceloom-narrow.png) | [窄屏待审列表](evidence/dsh-narrow.png) |
| DSH 原生抽屉与详情 | 参考页的抽屉由 Myceloom 自身提供 | [键盘聚焦原生入口](evidence/dsh-narrow-native-drawer.png) · [打开订单提案及证据](evidence/dsh-detail.png) |

两端显示同一组资产更新、资产新建和指标新建记录。核对业务分组与选中反馈、筛选位置、表头、标签、待审时间顺序、行密度及行末审核动作。DSH 使用宿主主题和两级导航。列表有独立状态筛选及状态列，原因是同页还承载待结算和历史。窄屏保留横向可滚动表格，在工作台内容上方显示业务导航。适配细节见[设计](design.md#宿主与参考页面适配)。

复现截图时，先写入字段和订单基线。退货候选使用同一资产结构并覆盖 `newAsset` 中的值。按 `pending` 的操作和时间生成三条待审记录，Myceloom 按其契约写入对应记录，DSH 提案可用合成会话标识。Myceloom 进入 `/changes`，DSH 在「变更」中选择「待审」。

## 操作证据

- 在同一组原生面板中选择「插件」「自动化任务」，从原生会话回到工作台。窄屏将键盘焦点移到抽屉的「语义工作台」并回车，焦点回到「导航」。从待审列表打开 `analytics.orders`，看见 `orders.sql#L1`，返回后焦点回到原审核按钮。
- 浏览器回归用真实锁版宿主和合成模型提交提案。覆盖空目录、无匹配项、读取失败重试、旧资产审批及指标页签选择、刷新后恢复当前记录、资产及审阅草稿、同屏会话及来源会话跳转。
- 审批回归核对资产创建和更新、独立指标创建和更新、拒绝、记录历史、冲突重提及中断续做。核对原决定、资产人工编辑和完整前后像。
- 在浅色与深色主题中同时查看多列差异和原生会话。宽屏拖拽侧栏及会话栏并复查保存的宽度，验证 1200px 下会话右侧工具栏能打开和收起。[深色同屏回归](evidence/dsh-dark-conversation.png)

## 现行规格

已同步本变更的增量。[全页资产工作流](../../../specs/fullpage-asset-workflow/spec.md) · [全页外壳](../../../specs/fullpage-shell-visuals/spec.md)
