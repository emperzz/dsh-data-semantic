# 批次 01 验收记录

2026-12-14，Windows，锁版 DSH 0.2.2-rc.5。使用临时运行目录、独立默认工作区、合成知识和 Playwright Chromium。启动与常规检查见 [README](../../../../README.md#验证)。

## 真实宿主与合成模型

- [预设浏览器用例](../../../../tests/semantic-agent-preset.browser.mjs) 通过本机 Messages SSE 端点观察 DSH 实际请求。首轮包含固定身份、受管技能和 Office 目录，声明 26 个工具，逐名断言。没有开发身份、两份工作区指令、无关文件系统技能、DSH 实现目录或 Web 开发提示。Standard 对照请求带上述开发上下文，仍可使用受管技能和知识工具。
- 在 Semantic 输入斜杠发现资产维护技能，调用 get_knowledge 读回合成字段。从原生侧栏打开工作台并返回同一会话。加载 office-xlsx 后新增 office_convert、office_recalculate、office_render。刷新后提交合成资产，记录为 pending，来源 ID 与发起会话相同，从变更页按该 ID 返回。
- 原生 New session 使用 Standard。空白会话在选择器往返切换时保留文字及 ID。归档当前会话后，在无主会话的选择器暂存 Standard，再从工作台展开，实际请求为 Standard。DSH 的显式选择优先。原生 startSession 和 connectWorkspace 可以复用同工作区内匹配或未记录模式的空白会话，业务显式新建不指定复用 ID。
- 在已开始的 Standard 放入文字和图片，390 像素窄屏用键盘新建 Semantic，输入框不带旧草稿，返回原会话后文字、图片仍在。此项曾复现丢图，改用原生引用后通过。未发送附件的保持范围限同一页面，不保证跨浏览器刷新恢复。
- [对象浏览器用例](../../../../tests/assistant-object-context.browser.mjs) 覆盖四类已发布引用、文字、文件引用、图片、未保存表单、键盘焦点、失效与无主会话创建。[对象单测](../../../../tests/assistant-object-context.test.mjs) 补充新建会话复核期间编辑、附件、归档及迁移冲突。

## 真实模型抽查

使用项目 DSH 配置的 MiniMax-M3.1-Flash，新建独立实例，只提供一条合成 Field。要求读取指定 ID、判断是否跨表唯一并且不提交。模型读出 synthetic_lotus_key，指出 identifier 不能证明跨表唯一，保留未知。核对变更数为 0。一次问答仅验证连通性与该样例，未评估自主维护质量。未使用真实业务知识或运行 BIRD 真实模型答题。

## 覆盖边界

本批验证 Office 工具的加载时机，未实际转换文档。时间和压缩沿用原生插件，未触发长上下文自动压缩。未改动 DSH 依赖、审批或存储。

## 验证结果

- 类型检查、工作区构建、Git 差异空白检查均通过。OpenSpec 本变更严格校验及全量 26 项严格校验通过。
- 全量 npm test 共 335 项，334 通过，0 失败，1 项需显式启用 Docker。另启用 BIRD_TEST_CONTAINER 后，bird-docker-snapshot.test.mjs 的 5 项含子测试均通过。
- 全量启动后新增归档和迁移两项保护测试。最终单独运行 dev.test.mjs 和 assistant-object-context.test.mjs 共 14 项全部通过。
- 定向浏览器最终串行 8/8 通过。覆盖 assistant-object-context 三项、semantic-agent-preset、managed-skills、workbench 的资产更新审阅与默认启动、bird-evaluation 的 A/B CSV 预览与刷新回放。早期并行运行中资产编辑入口和表单校验等待曾超时，单独复跑与最终串行均通过，未放宽超时。未运行完整浏览器套件。

## 独立审阅与修复后回归

- 独立审阅复现了新会话被移除后仍写入引用的问题。补测发现，目标从工作区脱离或原生打开失败也可能继续写入。现在等待新绑定就绪，监视目标占位、归档及工作区归属，允许工作区成员通知晚于会话占位。失效时不追加、不打开。
- 新建与提案入口在导航完成前复核会话、工作区及归档状态。原生暂存模式优先的规则已补入按钮提示、使用说明和规格。真实请求验证了展开会话和新建 Semantic 两个入口的暂存 Standard 行为。
- 修复后复审未发现阻塞项。类型检查、构建和 41 项定向测试通过，覆盖对象引用、宿主装配、宿主接口及受管技能。锁版 DSH 浏览器回归 5/5 通过，覆盖三项对象用例、Semantic 预设及默认启动和发起提案。此前全量单测及真实模型抽查未在本轮重复执行。
