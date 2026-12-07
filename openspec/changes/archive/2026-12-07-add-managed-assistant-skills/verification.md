# 自定义技能迁移验收

2026-12-07 使用 Windows Edge 158.0.4370.61 对照 Myceloom `d0d8346` 与 DSH `0.2.2-rc.5`。两端使用独立的临时目录、浅色主题和 1440 × 900 视口。删除确认另以 390 × 850 视口核对。两端新建同一合成技能 `demo-orders`，显示名为「订单核对」，描述为「检查订单编号」。DSH 的初始列表同时包含随包提供的四份技能。

| 操作 | Myceloom | DSH 工作台 |
| --- | --- | --- |
| 空目录 | [空列表](evidence/myceloom-empty.png) | [删除实例内所有技能后的空列表](evidence/dsh-empty.png) |
| 新建与预览 | [新建](evidence/myceloom-editor.png) · [Markdown 预览](evidence/myceloom-preview.png) | [新建](evidence/dsh-editor.png) · [Markdown 预览](evidence/dsh-preview.png) |
| 查看启用状态 | [保存后的列表](evidence/myceloom-list.png) · [停用](evidence/myceloom-disabled.png) | [保存后的列表](evidence/dsh-list.png) · [停用](evidence/dsh-disabled.png) |
| 确认删除 | [窄屏确认](evidence/myceloom-narrow-delete.png) | [窄屏确认及键盘焦点](evidence/dsh-narrow-delete.png) |
| 调用技能 | Myceloom `agent-skills` 规格定义原生目录和按需加载 | [同一会话的斜杠菜单](evidence/dsh-slash-menu.png) · [原生调用记录](evidence/dsh-slash-invocation.png) |

两端均从列表打开单列表单，填写 ID、名称、描述和正文，切换 Markdown 预览，保存后返回列表。DSH 使用现有工作台导航、表单和主题令牌。切换工作台页签时保留未保存稿，显式取消或返回列表时确认丢弃。DSH 列表显示新的原生调用名，非法文件名显示可删除的诊断。[非法文件](evidence/dsh-invalid.png)

DSH 浏览器测试先打开会话并预热技能目录，再从工作台新建技能，回到同一会话选择该技能并发送。合成模型收到初始正文。工作台保存第二版后，原生 `skill` 工具读取第二版。直接编辑 Markdown 文件后，同一会话的下一轮读到第三版，先前的工具回执保留第二版。停用后技能从斜杠菜单移除，模型也无法读取。每一步使用相同的会话标识。

存储和接口测试覆盖实例目录缺失时只读默认内容、重复 ID、非法输入、过期写入、停用、删除默认技能后重开、非法文件删除、调用名避开原生命令，以及管理列表与正文分开返回。打包预检确认四份技能 Markdown 均在插件发布文件中。独立代码审阅核对了 DSH 所有者连接、浏览器目录缓存、调用名冲突、非法文件和保存期间的导航。

通过的验证命令

- 本变更的 OpenSpec 严格校验、TypeScript 类型检查和全工作区构建。
- 单元与集成回归以测试并发度 2 执行，202 项通过。包含锁版宿主的端口冲突与重启测试。
- Edge 浏览器通过技能全流程和默认工作台导航回归。技能全流程在最新的窄屏导航样式下重跑通过。
