
# 阶段 4 交付路线图

本页记录全页工作台体验与阶段 4 后续业务的统一执行顺序。每个 change 以可操作的用户路径为交付单元。可独立验收的呈现和只读查询先做；改变决定、写入或恢复语义的页面与相应领域流程同批验证。

## 已交付的起点

- [资产更新审批和人工编辑](../openspec/changes/archive/2026-12-02-add-asset-update-review/verification.md) 已验收普通完整基线、人工编辑审计、锁、冲突和结算恢复。
- [全页工作台与资产流程](../openspec/changes/archive/2026-12-02-add-fullpage-asset-workflow/verification.md) 已交付资产目录、结构化表单、审阅及同屏 DSH 会话。已归档的独立指标能力继续可用。[C4 验收](../openspec/changes/archive/2026-12-02-add-metric-proposal-review/verification.md)
- [共享样式修复](../openspec/changes/archive/2026-12-02-fix-plugin-panel-style-leak/verification.md) 和 [面板退役](../openspec/changes/archive/2026-12-02-retire-semantic-panel-client/verification.md) 已归档。全页工作台是唯一语义操作界面，宿主和共享实现仍由插件包复用。
- 1A 的工作台主题对齐已归档。[验收记录](../openspec/changes/archive/2026-12-02-align-workbench-theme-tokens/verification.md)
- 资产契约分区已归档，后续表单和审阅可复用字段路径解释。[验收记录](../openspec/changes/archive/2026-12-02-derive-asset-sections-from-model/verification.md)

## 执行顺序

| 批次 | OpenSpec change | 先决条件 | 可独立验收的结果 |
| --- | --- | --- | --- |
| 1A | [align-fullpage-shell-visuals（已归档）](../openspec/changes/archive/2026-12-03-align-fullpage-shell-visuals/proposal.md) | [已交付的工作台主题映射](../openspec/specs/workbench-visual-language/spec.md) | 窄屏、拖拽、键盘和会话展开时都能导航和审阅。 |
| 1B | [align-workbench-information-architecture（已归档）](../openspec/changes/archive/2026-12-03-align-workbench-information-architecture/proposal.md) | 全页外壳及现有资产、指标提案 | 从 DSH 原生工具组进入工作台，按知识对象导航，从统一变更页打开资产和指标提案及历史。 |
| 1B2 | [align-workbench-myceloom-visual-language（已归档）](../openspec/changes/archive/2026-12-03-align-workbench-myceloom-visual-language/proposal.md) | 1B 的导航与现有工作台主题映射 | 工作台自有区域呈现 Myceloom 视觉基线，宿主原生区域保持宿主观感。 |
| 1C | [improve-asset-catalog-navigation（已归档）](../openspec/changes/archive/2026-12-03-improve-asset-catalog-navigation/proposal.md) | 1B 的导航、现有目录规则及[资产元数据](../openspec/specs/asset-schema-metadata/spec.md) | 从中央资产表格选择记录，在右侧查详情，进入分区表单核对校验与 YAML，绑定列、保存并回查历史。 |
| 1D | [port-review-interaction-patterns（已归档）](../openspec/changes/archive/2026-12-03-port-review-interaction-patterns/verification.md) | 1B 的变更入口与 1C 的资产编辑呈现 | 从变更列表打开有多列变化的提案，在审阅页定位字段、查证据和历史，走通批准和续做。 |
| 2 | [add-knowledge-object-workflows（已归档）](../openspec/changes/archive/2026-12-03-add-knowledge-object-workflows/verification.md) | 1C 的共享目录查询和 1D 的审阅呈现 | 逐个开放字段、领域知识、指标导航，用相应对象的目录、编辑和审阅页面验收。 |
| 2A | [add-web-asset-creation（已归档）](../openspec/changes/archive/2026-12-04-add-web-asset-creation/verification.md) | 1C 的资产表单和资产事务结算 | 从空资产目录填表直接建档，核对校验、保存快照、冲突和中断续做。 |
| 3 | [add-reference-safe-delete-and-rename（已归档）](../openspec/changes/archive/2026-12-04-add-reference-safe-delete-and-rename/verification.md) | 各对象维护入口与单文件恢复 | 预览具体引用，验证人工删除、资产改名、历史链和中断恢复。 |
| 4A | [extend-asset-update-review（已归档）](../openspec/changes/archive/2026-12-04-extend-asset-update-review/verification.md) | 只读差异和普通资产审批 | 定向列冲突可定位，预检和批准由领域层判断，编辑后批准、撤回和替代可追溯。 |
| 4B | [add-batch-proposals-and-auto-review（已归档）](../openspec/changes/archive/2026-12-04-add-batch-proposals-and-auto-review/verification.md) | 4A 的审批前置判断和结算 | 批量条目部分成功、逐项重试，显式自动策略受限且有审计。 |
| 5 | [add-asset-dependency-import（已归档）](../openspec/changes/archive/2026-12-05-add-asset-dependency-import/verification.md) | 字段和指标目录规则、资产审批与只读对照 | 纯字段包与字段加指标包分别预览，现有依赖可确认，资产和新依赖只结算一次。 |
| 6 | [add-audited-lineage-attachment（已归档）](../openspec/changes/archive/2026-12-05-add-audited-lineage-attachment/verification.md) | 第 3 批的引用保护与第 5 批的多文件恢复机制 | 对已有下游预览血缘挂载，验证成环、局部发布失败、分歧和续做。 |
| 7A | [add-assistant-knowledge-discovery（已归档）](../openspec/changes/archive/2026-12-06-add-assistant-knowledge-discovery/verification.md) | 已交付的对象目录与候选校验 | 在原生会话查询已发布知识和契约，预检并修正候选后提交提案。 |
| 7B | [add-assistant-object-context（已归档）](../openspec/changes/archive/2026-12-06-add-assistant-object-context/verification.md) | 7A 的对象读取与原生会话草稿接口 | 从已保存对象直接带入会话草稿，手动发送并读取对象。 |
| 8A | [add-metric-discovery（已归档）](../openspec/changes/archive/2026-12-07-add-metric-discovery/verification.md) | 第 2 批的指标目录及编辑器 | 保存前发现同口径与可选上级，展开并定位指标依赖。 |
| 8B | [enable-asset-import-review-edits（已归档）](../openspec/changes/archive/2026-12-07-enable-asset-import-review-edits/verification.md) | 第 5 批的联合建档与恢复 | 审阅时纠正绑定并核对修正后的发布计划，按批准快照恢复与回查。 |
| 9 | [add-managed-assistant-skills（已归档）](../openspec/changes/archive/2026-12-07-add-managed-assistant-skills/verification.md) | 第 7A 批的助手知识工具与 DSH 原生会话 | 在工作台新建、编辑和启停技能，并在同一会话通过斜杠菜单或模型工具读取当前正文。 |
| 10 | [add-sqlite-data-source（已归档）](../openspec/changes/archive/2026-12-08-add-sqlite-data-source/verification.md) | 全页工作台与 DSH 宿主接口 | 保存 SQLite 文件或目录配置，从工作台和原生会话发现数据源、查看结构并执行只读查询。 |

先用现有资产和指标提案完成第 1 批验收，再逐个开放新对象目录。引用选择可先完成共享查询。第 3 批和 4A 的业务先决关系独立，两者都会修改领域写入与记录契约。第 5 批与自动审批没有硬依赖。短会话可以交付表中一个 change 或第 2 批中的一个对象，按实际验证更新相应待办。

第 7B 批通过第 7A 批的对象详情工具完成会话内回读。第 8A 批的指标发现和第 8B 批的联合审阅纠错各有独立入口和验收场景，可分别交付。

## 共用的技术边界

BIRD 原位批次浏览和后台任务控制的开发顺序、依赖及验收见 [BIRD Web 评测工作台开发交接](bird-web-evaluation-roadmap.md)。

- **宿主与 UI。** 锁版为 DSH `0.2.2-rc.5`。全页 bundle 自建根布局，在当前 [装配方式](../packages/semantic-fullpage/cordis.patch.yml) 下继续使用宿主原生会话、侧栏、设置及主题 presenter。业务入口在 [全页客户端](../packages/semantic-fullpage/src/client.tsx)，共享审阅组件和宿主接口分别位于 [审阅组件](../packages/semantic-plugin/src/proposal-reviews.tsx) 与 [宿主入口](../packages/semantic-plugin/src/host.ts)。
- **元数据与路径。** 资产采用 [model.json](../packages/semantic-core/schema/model.json)，字段采用 [field-model.json](../packages/semantic-core/schema/field-model.json)。共享路径匹配负责契约模板 `columns[].field_id` 与实例 Pointer `/columns/0/field_id`。表单形态仍由对象契约和业务交互决定。
- **读与写。** 资产目录、人工编辑和提案接口已提供基本数据，检查 [API 类型](../packages/semantic-plugin/src/review-api.ts)。只读比较复用现有候选及快照。需要实时目录确认、策略、审计或恢复的新动作由相应业务 change 增加认证入口和领域规则。助手通过工具提交，工作台的人工作业由宿主注入操作者。
- **兼容。** 延续 `.yml` 原位替换、严格文件名诊断、有效重命名链、已结算记录未知提案键豁免、现行版本与 applying 恢复约定。已归档的兼容审查与首批设计提供读取边界。[兼容审查](legacy-contract-compat-review.md) · [资产更新设计](../openspec/changes/archive/2026-12-02-add-asset-update-review/design.md)

## 逐阶段前端对照与验收

**每个迁移批次的硬约束。** 凡是本次交付涉及用户可见页面、控件或状态，对应前端与领域功能在同一 change、同一批次验收。以 Myceloom `d0d8346` 的实际页面为基准，逐项对齐信息架构、区域布局、元素和状态、视觉层级和密度、主要操作顺序及反馈。只有领域实现的批次在验收记录中注明没有用户可见面。已归档页面的已知缺口由 1B 至 1D 验收。

- 每个 change 的设计指明参考页面、组件及状态，增量规格写出可观察的页面和操作，任务明确浏览器证据。参考页缺少某个状态时，沿用最接近的 Myceloom 交互和现有 DSH 工作台组件，写明依据。
- 在相同视口和可比数据状态下对照 Myceloom 与锁版 DSH，记录版本、合成样例、操作路径和两侧截图。涉及表单、确认或审阅时，走完主要操作并核对失败、空态和续做等本批涉及的状态。宿主入口核对折叠、窄屏、键盘和同一会话。
- DSH 原生会话、权限、主题、导航扩展机制及本项目已确定的领域规则构成适配边界。必要偏差在 change 的设计与验收记录写明受影响的元素或步骤、原因及对应做法。其余可对齐项有未解决的差距时，前端验收保持待完成，不能以接口、样式 token 或构建通过替代。

## 验收与归档

- 第 1 批的共同浏览器走查使用有数据的合成目录和多列编辑及提案样例。从 DSH 原生入口找到指定资产，定位并修改一列，核对校验与 YAML，读懂提案差异，在历史中找回结果。会话展开时核对宽窄视口、明暗、键盘和真实页面截图。
- 业务批次分别验证正常入口、拒绝路径、冲突可定位和审计可查。涉及恢复时，在对应的磁盘操作边界模拟中断，检查原决定、完整快照、权限以及单次结算。
- 计划中的行为以各 change 的增量规格为准。实施前按 [AGENTS.md](../AGENTS.md) 严格校验；归档前重读已经更新的主规格，合并受影响场景，保留已存在的验收条件。归档时更新本页中的 change 链接及状态，并验证随归档移动的相对链接。
