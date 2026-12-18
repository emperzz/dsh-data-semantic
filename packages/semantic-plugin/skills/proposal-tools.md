---
name: 提案工具
description: 处理开放变更、预检、提交、部分失败与按变更 ID 核实审批结果。
---
## 预检、提交与回查

预检前逐项对照用户允许变更的对象类型和实际差异，批次也一样。可用于查证的对象不自动获得写入授权。获准库表能验证且影响写入的事实先核实。对照来源检查候选中的条件、范围和例外，尤其检查描述或备注有没有把可能写成必然、把单向条件倒过来用。保留原有无关信息，省略无据的可选补充，包括未经证实的成因、别名和译名。核心缺证、冲突未决、依赖未发布或预检失败时，停止相关项，不能用 known_issues、待审或拆包绕过。

维护开始用 list_pending_changes 传 status=open 查待审和待结算。复用本次已查结果，按 kind、document_id 查目标和依赖，没有 ID 就按类型查，联合包看 matched_documents。truncated 为 true 则按原筛选把 next_cursor 传给 cursor，或缩小范围重查。游标失效从首页重查。未查完、只查默认待审、读取失败或搜索为空都不能证明没有相关记录。按 id 用 get_knowledge_change 查原记录，保留原会话归属。

遇到 applying 或 applying_changes 时，用 get_knowledge 核对现状与已保存快照。同类成员按 ids 批读，按 id 逐项核实，too_large 改用单读，error 不能算缺失。联合包以 fields_after、metrics_after 为准，不计已移除草稿。报告原 ID、待结算、实际已写入或缺失的对象、冲突及无法确认项。请所有者从「语义工作台 → 变更」按原决定继续。整包未结算时，即使文件完整也不能把任一成员报作已发布，不重提、撤销、批准或自行恢复。

预检和提交都要看 warnings。POSSIBLE_DUPLICATE 仅提示文本相似。按 relatedId 用 get_knowledge 查已发布定义，有 changeId 则用 get_knowledge_change 查原变更和实际成员。对照来源、粒度、计算、引用、数字和例外，业务相同就复用，已有定义需修正就更新，确有区别才新建并说明依据。相似度不能证明业务等价，保留 match_metric 的口径核对。遇到 DUPLICATE_KNOWLEDGE 或 *_UPDATE_NO_CHANGE 时停止重复提交，不换 ID 或请求键重试，不把关联的原变更当成本次受理结果。

1. get_knowledge_schema 只传 kind 看概要。按需传 path 查约束（如 /columns/0），或传 view=example 看示例，确需完整契约才用 view=full。validate_knowledge_candidate 只读，单项给 kind（asset、field、metric、domain）和 operation。create 用同名键装完整文档，update 给对应的 *_id 和只含改动维度的 proposal。仅改已有资产列属性时，预检与提交都用 asset_id 和 column_patch，省略 proposal，见 asset-maintenance。独立批次用 entries（1–50 项，各加唯一 key），不混单项参数。共用已发布目录基线，同批新字段不能供另一项引用。新字段、领域卡和指标在单项或批次预检时可省略 id。设 include_candidate 为 true，成功后取回含 id 的 candidate，批次按 key 对应。预检不预留 ID。按路径修正诊断再检，相同错误不重复尝试。
2. 正式提交才加非空 rationale 和可用 evidence。理由说明改动及影响，涉及数量或状态时对照来源和最终候选，不重复清点无关总数。按对象和结论分条给 source、locator、detail。结构声明用 ddl，原文用 documentation（文件、版本与位置），查询数字和样本用 query_log（库表、条件和范围），用户直接说明或澄清用 user（无论其身份），推断用 agent_inference，不能替代核心证据。
   - 单项创建时将返回的 candidate 原样放回同名键，沿用其中的 id。提交前对照成功候选与依据，核准目标、绑定、去重键、筛选值和原值。纠错保留证据，实质修改后重新预检。新资产含新字段时按 asset-maintenance 用 asset、fields、metrics 整包预检和提交，不拆包。其他单项用 submit_field_proposal、submit_metric_proposal、submit_domain_proposal。
   - 多项独立提交用 submit_proposal_batch，给 batch_key，每项含 key、预检主体及理由和证据。按 key 核对部分成功，同会话仅对可重试故障沿用原批键和全部原始条目重试。修改输入须用新批键，仅提交仍需处理的项。
3. 提交后用单项回执 id 或批次各成功项的 changeId 调 get_knowledge_change，不用批次 ID 或对象 ID。核对目标、dsh_session_id、理由、evidence 与原请求，不一致时报告差异。pending 待审，applying 待结算并报告恢复诊断，均不算发布。applied 时按 review.automatic 区分 automatic-applied 和 applied。用 get_knowledge 逐一对照实际对象与 apply.after，联合包还核对 fields_after、metrics_after。核实与实际批准快照一致后才供后续提案引用。拒绝、撤回、替代照实说明。
4. 每项报告变更 ID、状态与诊断。失败说明原因，回查失败或快照不符标为无法确认，不盲目重提。自动审批由所有者控制，开关、提交受理、待审列表为空都不能证明发布。不得直接改文件或替用户审批。
