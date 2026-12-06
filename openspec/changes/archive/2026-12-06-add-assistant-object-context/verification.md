# 助手对象上下文验收

2026-12-06 使用 Windows Edge `158.0.4370.61`，在浅色主题及 1440 × 900 视口对照 Myceloom `d0d8346` 与 DSH `0.2.2-rc.5`。两端在独立目录使用合成资产 `analytics.orders`、逻辑字段 `order_key` 和领域卡「结算约定」。DSH 加入独立指标「订单总数」，并使用 390 × 850 视口检查键盘操作。模型和知识目录均为合成样例。

| 操作 | Myceloom | DSH |
| --- | --- | --- |
| 在已保存对象上发起询问 | [资产编辑区入口](evidence/myceloom-asset-editor.png) | [资产详情入口](evidence/dsh-asset-detail.png) |
| 把资产带入原生输入框 | [右侧原生面板](evidence/myceloom-asset-composer.png) | [缺少主会话时创建并聚焦新会话](evidence/dsh-new-session.png) |
| 编辑领域卡正文后询问 | [追加后显示已保存版本提示](evidence/myceloom-dirty-editor.png) | [点击前显示已发布版本提示](evidence/dsh-dirty-editor.png) |
| 从仍显示的详情或编辑区询问已删除资产 | [提示返回目录](evidence/myceloom-missing-object.png) | [提示失效并提供重新读取详情](evidence/dsh-missing-object.png) |

Myceloom 的 `AskAssistantButton` 先查询对象，再通过 `panel-bridge.ts` 让 iframe 中的 DSH 追加对象标识。DSH 全页工作台在同一布局内通过保留的 `SessionBinding` 调用 `SessionInputResolver.requestDraftInitialization`，并调用原生输入面聚焦。入口沿用工作台详情操作区和表单标题区。指标沿用资产、字段和领域卡的入口位置与反馈。[设计取舍](design.md#decisions)

锁版浏览器从四类详情带入对象，核对同一个原生会话，并从四类编辑区重复追加。资产场景核对已有文字、原生文件引用和图片附件保留，移除合成图片后手动发送。四类详情发送后由本地模拟模型调用 `get_knowledge`，核对已发布对象。另行核对未保存的新建字段没有入口，领域卡未保存正文保留在表单，变更列表保持为空。[回归用例](../../../../tests/assistant-object-context.browser.mjs)

浏览器用延迟的详情响应验证草稿在等待中被修改、切到其他业务页后切回的情形，并在初始会话归档后验证原生创建路径。删除合成文件后，从仍打开的详情和脏表单检查失效提示与恢复操作。宿主接口回归注入创建拒绝、追加阻止、禁用输入、工作区丢失或变化、主会话短暂切换及创建期间对象删除，核对追加与选中会话的调用结果。[宿主接口回归](../../../../tests/assistant-object-context.test.mjs)

在 390 × 850 视口按 Enter 启动领域卡编辑区入口，输入框获得焦点且仅包含已发布对象标识。按 Enter 收起会话后，焦点返回原「询问助手」按钮，未保存正文仍在表单中。[窄屏操作](evidence/dsh-narrow-composer.png)

180 项 Node 回归和 18 项锁版 DSH 浏览器回归通过。四路并发的一次运行中，既有资产依赖导入用例等待原生输入框超时，完整套件以两路并发复跑后通过。启动版本与装配检查、构建、类型检查、知识契约、OpenSpec 严格校验及 Git 差异检查均通过。回归命令见 [README 验证](../../../../README.md#验证)。设置 `SEMANTIC_OBJECT_CONTEXT_EVIDENCE_DIR` 可保存 DSH 截图。

路线图的 7A 知识读取依赖已归档。[阶段 4 交付路线图](../../../../docs/workbench-visual-roadmap.md#执行顺序)
