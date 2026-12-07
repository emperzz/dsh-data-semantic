---
name: 提案工具
description: 按当前知识契约预检候选，提交资产、字段、指标、领域卡及批量提案，并核对审核状态。
---
## 选择当前入口

- 使用 `get_knowledge_schema` 确认结构，用 `validate_knowledge_candidate` 预检目标和引用。核对当前已发布知识后再准备修改。
- 资产入库使用 `submit_asset_creation`，需要随资产导入至少一个新字段时使用 `submit_asset_import`，新指标可随包提交，只有字段时传空 metrics 数组。已有资产用 `submit_asset_update`，具体参数以工具声明为准。
- 独立的字段、指标、领域知识使用 `submit_field_proposal`、`submit_metric_proposal`、`submit_domain_proposal`。多项独立变更可使用 `submit_proposal_batch`，按返回的条目结果修正和重试失败项。
- 用 `list_pending_changes` 或 `get_knowledge_change` 核对结果。向用户指出工作台「变更」中的提案 ID 和实际状态。撤回资产更新时按 `withdraw_asset_update` 的会话和状态要求操作。
- 枚举值用 JSON 字符串保留前导零。列绑定使用实际字段或指标引用。对计算、筛选、粒度或父指标存在歧义的候选，先注明依据并确认口径。技能说明与工具权限独立，知识写入走当前工作台审批规则。
