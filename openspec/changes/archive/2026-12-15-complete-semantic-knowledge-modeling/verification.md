# 批次 04 验收记录

2026-12-15，在 main 的 af7068f 上实施。运行环境与真实模型观察见[第一阶段综合验收](stage-one.md)，标准命令见[README](../../../../README.md#验证)。此处区分程序、固定模型响应与真实模型证据。

## 需求与检查入口

| 本次增量 | 实现 | 程序和宿主检查 |
| --- | --- | --- |
| 八项技能与实例优先 | [清单及提供方](../../../../packages/semantic-plugin/src/managed-skills.ts)、[包内资源](../../../../packages/semantic-plugin/build.mjs) | [实例测试](../../../../tests/managed-skills.test.mjs)逐一核对原生名、同 ID 自定义、停用前缓存的候选、删除标记和重启。管理页测试在原会话改正文、停用和删除，重启检查空目录。 |
| 指标匹配和提交 | [建模指引](../../../../packages/semantic-plugin/skills/metric-modeling.md)、[工具参数](../../../../packages/semantic-plugin/src/metric-proposal-tool.ts) | [工具回归](../../../../tests/semantic-knowledge-modeling.test.mjs)查 SQLite 两条已支付明细和一个去重键，检查显式 ID、数组错误、父级剩余条件、编辑排除、待审依赖、循环与复合公式。人工批准后再创建下游。自动批准后核对回执和对象。[发现测试](../../../../tests/metric-discovery.test.mjs)另测 IN 集合、字面量类型、不可安全改绑与损坏目录。 |
| 领域与证据 | [领域卡](../../../../packages/semantic-plugin/skills/domain-knowledge.md)、[来源库](../../../../packages/semantic-plugin/skills/source-library.md)、[提案](../../../../packages/semantic-plugin/skills/proposal-tools.md) | [浏览器测试](../../../../tests/semantic-knowledge-modeling.browser.mjs)和[合成手册](../../../../tests/support/order-policy-v2.docx)核对原文、两项单独提案、审批来源与同一会话。已有的[卡片回归](../../../../tests/knowledge-object-proposals.browser.mjs)覆盖关联卡、更新和过期基线。 |
| 单表与独立字段边界 | [资产路径](../../../../packages/semantic-plugin/skills/asset-maintenance.md)、[预检](../../../../packages/semantic-plugin/src/knowledge-discovery-tools.ts)、[联合建档](../../../../packages/semantic-plugin/src/asset-import-tool.ts) | [宿主测试](../../../../tests/host.test.mjs)确认数字版本的预检诊断与正式拒绝。[分流测试](../../../../tests/semantic-table-maintenance.test.mjs)检查独立批次已发布基线、阻塞和重放。实际任务中的范围限制见阶段抽查。 |

## 批准与中断

独立提交沿用原生会话。预检不带理由和证据。单项字段、卡片可由宿主分配 ID，批次预检不代填；独立指标创建显式带 ID。批次共享已发布基线，联合建档要求有新字段，只能对可独立成员预检。没有新增联合包预检。

[指标中断](../../../../tests/metric-proposal-review.test.mjs)在临时目录分别中断于创建链接前和结算前。get_knowledge_change 读回 applying、原会话记录、证据、批准快照和 CHANGE_NOT_SETTLED。读操作不结算，依赖变化仍会阻止恢复，恢复后沿用首次批准。回查损坏文件和重复 ID 仍失败。批次混合失败与原键重试、所有者设置变更与恢复另见[批次回归](../../../../tests/batch-proposals-and-auto-review.test.mjs)。无法确认时不重投是技能要求，没有新增幂等或自动恢复逻辑。

## 宿主与真实决策

- 独立 DSH，使用本机合成 Messages 响应，固定调用顺序。工作区 Markdown 读取到规则和无关操作指令。原生会话实际上传 DOCX，首条请求仅含只读副本位置，office-docx 激活后转换，再用原生 read 读取临时文本。确认第 3 节明确了测试渠道例外。只声明工具或取得临时文件名不计为读到材料。早期脚本仅查最后一条消息，遗漏激活后追加声明之前的工具结果，已改查本轮最近回执。
- [Semantic 身份](../../../../packages/semantic-fullpage/cordis.patch.yml)增加工作区、授权外部路径及附件的查找边界。[预设对照](../../../../tests/semantic-agent-preset.browser.mjs)分别检查 Semantic 和 Standard。没有新增文件访问控制。真实模型的跨实例失败及复测限制见阶段记录。
- 合成端点的正文、公式和证据内容由测试预设，能够验证宿主传递、持久化、回查与对象比对。忽略文档指令、推断边界和任务分流单独以[真实模型抽查](stage-one.md)为依据。
- 独立审阅发现已有资产依赖和多库同名指引存在歧义，已统一授权与定位规则。补强显式指标 ID、完整例外范围及中断回查断言。审阅者复跑三文件 20 项，另在内存验证嵌套 OR、IN 和更新 null。最后一轮静态复审未发现新增阻断。没有改变知识契约、审批算法、存储或恢复写入路径。

## 回归结果

- 锁版 CLI 报告 0.2.2-rc.5。类型检查、构建、五类契约正反例及模型路径均通过。合成目录共八份，资产一、字段二、领域卡一、指标三、变更一，零诊断。
- 受管技能、宿主、指标审批、知识建模和单表分流五个文件共 42 项通过。全量 npm test 按四个文件并发，351 项中 350 通过、零失败、1 项默认跳过。显式启用本地 Docker 后单独复跑快照文件，含子测试共 5 项通过。两次结果不相加。全量单测启动后仍有版本诊断及技能调整，五文件复测含新版诊断。
- 完整 npm run test:browser 包含 18 个文件，39 项中 37 通过、1 失败、1 超时取消，零跳过。附件用例在完整集合与定向复跑中均通过。现有容器用例使用本地镜像和合成端点，没有调用真实题集评测。
- [设置重启用例](../../../../tests/bird-evaluation.browser.mjs)读取独立执行计划时复现路径错误。Windows 的 TEMP 是短路径，持久化父路径是规范路径。仅将该测试的 home 先做 realpath，保留路径一致性校验、模型绑定和重启回放断言。修正后独立通过。
- 同文件八题报告用例全量超时，单独复跑曾在读取报错区域时超时，带跟踪运行仍到达 180 秒上限，终止了已报告超时但未退出的测试子进程。使用仓库内独立临时目录和 Node 编译缓存单独复跑，原断言及超时不变，175.4 秒通过。耗时接近上限，未确定单一根因。综合复跑后 39 项均有通过记录，未在修复后重新执行整套浏览器命令。
- 缺件抽查后补充身份边界，重新构建。附件和单表用例串行复测通过。仓库内临时实例的 Standard 对照未发现测试开发技能，将夹具从页面加载后移至宿主启动前，在默认临时位置按原断言复跑通过。未确认是目录还是发现时序导致初次失败。独立复审核对了来源指引、附件测试和 Windows 路径改动。

## 验收边界

四项增量要求均有实现和验证依据，覆盖限于上述夹具。来源范围及证据归类依赖助手遵循，真实模型有失败样例，不能据此承诺强隔离、全自动正确或无条件停止。临时实例批量清理被自动审批拒绝，系统临时目录保留 23 个本轮 sw04- 前缀的合成实例，未纳入版本控制。
