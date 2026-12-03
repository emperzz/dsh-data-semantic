
# 阶段 4 交付路线图

本页记录全页工作台体验与阶段 4 后续业务的统一执行顺序。每个 change 以可操作的用户路径为交付单元。可独立验收的呈现和只读查询先做；改变决定、写入或恢复语义的页面与相应领域流程同批验证。

## 已交付的起点

- [资产更新审批和人工编辑](../openspec/changes/archive/2026-12-02-add-asset-update-review/verification.md) 已验收普通完整基线、人工编辑审计、锁、冲突和结算恢复。
- [全页工作台与资产流程](../openspec/changes/archive/2026-12-02-add-fullpage-asset-workflow/verification.md) 已交付资产目录、结构化表单、审阅及同屏 DSH 会话。已归档的独立指标能力继续可用。[C4 验收](../openspec/changes/archive/2026-12-02-add-metric-proposal-review/verification.md)
- [共享样式修复](../openspec/changes/archive/2026-12-02-fix-plugin-panel-style-leak/verification.md) 和 [面板退役](../openspec/changes/archive/2026-12-02-retire-semantic-panel-client/verification.md) 已归档。全页工作台是唯一语义操作界面，宿主和共享实现仍由插件包复用。
- 1A 的工作台主题对齐已归档。[验收记录](../openspec/changes/archive/2026-12-02-align-workbench-theme-tokens/verification.md)
- 1B 的资产契约分区已归档，后续表单和审阅可复用字段路径解释。[验收记录](../openspec/changes/archive/2026-12-02-derive-asset-sections-from-model/verification.md)

## 执行顺序

| 批次 | OpenSpec change | 先决条件 | 可独立验收的结果 |
| --- | --- | --- | --- |
| 1A | [align-fullpage-shell-visuals（已归档）](../openspec/changes/archive/2026-12-03-align-fullpage-shell-visuals/proposal.md) | [已交付的工作台主题映射](../openspec/specs/workbench-visual-language/spec.md) | 窄屏、拖拽、键盘和会话展开时都能导航和审阅。 |
| 1B | [port-review-interaction-patterns](../openspec/changes/port-review-interaction-patterns/proposal.md) | [资产元数据和路径解释](../openspec/specs/asset-schema-metadata/spec.md) | 含多列变化的资产提案能定位字段、查证据和历史，既有批准及续做仍通。 |
| 1B／2 前置 | [improve-asset-catalog-navigation](../openspec/changes/improve-asset-catalog-navigation/proposal.md) | 已有资产、字段和指标目录读规则 | 找到指定类型和状态的资产，为列选择现有字段或指标，保存并查回历史。 |
| 2 | [add-knowledge-object-workflows](../openspec/changes/add-knowledge-object-workflows/proposal.md) | 共享目录查询和审阅呈现 | 字段、领域卡各自完成提案和人工维护，独立指标补齐人工维护。按对象验收。 |
| 3 | [add-reference-safe-delete-and-rename](../openspec/changes/add-reference-safe-delete-and-rename/proposal.md) | 各对象维护入口与单文件恢复 | 预览具体引用，验证人工删除、资产改名、历史链和中断恢复。 |
| 4A | [extend-asset-update-review](../openspec/changes/extend-asset-update-review/proposal.md) | 只读差异和普通资产审批 | 定向列冲突可定位，预检和批准由领域层判断，编辑后批准、撤回和替代可追溯。 |
| 4B | [add-batch-proposals-and-auto-review](../openspec/changes/add-batch-proposals-and-auto-review/proposal.md) | 4A 的审批前置判断和结算 | 批量条目部分成功、逐项重试，显式自动策略受限且有审计。 |
| 5 | [add-asset-dependency-import](../openspec/changes/add-asset-dependency-import/proposal.md) | 字段和指标目录规则、资产审批与只读对照 | 纯字段包与字段加指标包分别预览，现有依赖可确认，资产和新依赖只结算一次。 |
| 6 | [add-audited-lineage-attachment](../openspec/changes/add-audited-lineage-attachment/proposal.md) | 第 3 批的引用保护与第 5 批的多文件恢复机制 | 对已有下游预览血缘挂载，验证成环、局部发布失败、分歧和续做。 |

先用现有资产流程完成第 1 批验收。引用选择可以提前做；第 2 批只需其共享查询与必要的审阅组件。第 3 批和 4A 的业务先决关系独立，若同时推进，注意两者都会修改领域写入与记录契约。第 5 批与自动审批没有硬依赖。短会话可以交付表中一个 change 或第 2 批中的一个对象，按实际验证更新相应待办。

## 共用的技术边界

- **宿主与 UI。** 锁版为 DSH `0.2.2-rc.5`。全页 bundle 自建根布局，在当前 [装配方式](../packages/semantic-fullpage/cordis.patch.yml) 下继续使用宿主原生会话、侧栏、设置及主题 presenter。业务入口在 [全页客户端](../packages/semantic-fullpage/src/client.tsx)，共享审阅组件和宿主接口分别位于 [审阅组件](../packages/semantic-plugin/src/proposal-reviews.tsx) 与 [宿主入口](../packages/semantic-plugin/src/host.ts)。
- **元数据与路径。** 资产采用 [model.json](../packages/semantic-core/schema/model.json)，字段采用 [field-model.json](../packages/semantic-core/schema/field-model.json)。共享路径匹配负责契约模板 `columns[].field_id` 与实例 Pointer `/columns/0/field_id`。表单形态仍由对象契约和业务交互决定。
- **读与写。** 资产目录、人工编辑和提案接口已提供基本数据，检查 [API 类型](../packages/semantic-plugin/src/review-api.ts)。只读比较复用现有候选及快照。需要实时目录确认、策略、审计或恢复的新动作由相应业务 change 增加认证入口和领域规则。助手通过工具提交，工作台的人工作业由宿主注入操作者。
- **兼容。** 延续 `.yml` 原位替换、严格文件名诊断、有效重命名链、已结算记录未知提案键豁免、现行版本与 applying 恢复约定。已归档的兼容审查与首批设计提供读取边界。[兼容审查](legacy-contract-compat-review.md) · [资产更新设计](../openspec/changes/archive/2026-12-02-add-asset-update-review/design.md)
- **交互参考。** 对照 Myceloom `d0d8346` 的目录、对象表单、证据、差异与审阅交互。继续沿用 DSH 的会话、权限与本项目已验收的页签和草稿生命周期。

## 验收与归档

- 第 1 批的共同浏览器走查使用合成目录。筛选找到指定资产，定位并修改一列，读懂提案差异，在历史中找回实际结果。保留同一 DSH 会话；在会话展开时核对宽窄视口、明暗、键盘和真实页面截图。
- 业务批次分别验证正常入口、拒绝路径、冲突可定位和审计可查。涉及恢复时，在对应的磁盘操作边界模拟中断，检查原决定、完整快照、权限以及单次结算。
- 计划中的行为以各 change 的增量规格为准。实施前按 [AGENTS.md](../AGENTS.md) 严格校验；归档前重读已经更新的主规格，合并受影响场景，保留已存在的验收条件。归档时更新本页中的 change 链接及状态，并验证随归档移动的相对链接。
