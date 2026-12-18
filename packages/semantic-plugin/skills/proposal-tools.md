---
name: 提案工具
description: 处理开放变更、预检、提交、部分失败与按变更 ID 核实审批结果。
---
## 预检、提交与回查

预检前逐项核对写入授权和实质差异，批次也一样。可查证不代表可改。获准库表能核实且影响写入的先查证。对照来源检查候选的定义、备注和用法，不能扩大范围、颠倒条件或把可能写成必然。保留无关信息，省略无据的成因、别名等补充。核心缺证、冲突未决、依赖未发布或预检失败时，停止相关项，不能用 known_issues、待审或拆包绕过。

维护开始用 list_pending_changes 传 status=open 查待审和待结算。复用本次已查结果，按 kind、document_id 查目标和依赖，没有 ID 就按类型查，联合包看 matched_documents。truncated 为 true 则按原筛选把 next_cursor 传给 cursor，或缩小范围重查。游标失效从首页重查。未查完、只查默认待审、读取失败或搜索为空都不能证明没有相关记录。按 id 用 get_knowledge_change 查原记录，保留原会话归属。

遇到 applying 或 applying_changes 时，用 get_knowledge 核对现状与已保存快照。同类成员按 ids 批读，按 id 逐项核实，too_large 改用单读，error 不能算缺失。联合包以 fields_after、metrics_after 为准，不计已移除草稿。报告原 ID、待结算、实际已写入或缺失的对象、冲突及无法确认项。请所有者从「语义工作台 → 变更」按原决定继续。整包未结算时，即使文件完整也不能把任一成员报作已发布，不重提、撤销、批准或自行恢复。

预检和提交都要看 warnings。POSSIBLE_DUPLICATE 仅提示文本相似。按 relatedId 用 get_knowledge 查已发布定义，有 changeId 则用 get_knowledge_change 查原变更和实际成员。对照来源、粒度、计算、引用、数字和例外，业务相同就复用，已有定义需修正就更新，确有区别才新建并说明依据。相似度不能证明业务等价，保留 match_metric 的口径核对。遇到 DUPLICATE_KNOWLEDGE 或 *_UPDATE_NO_CHANGE 时停止重复提交，不换 ID 或请求键重试，不把关联的原变更当成本次受理结果。

1. get_knowledge_schema 只传 kind 看概要，按需传 path 查约束、view=example 看示例，确需完整契约才用 view=full。validate_knowledge_candidate 只读。
   - 单项给 kind（asset、field、metric、domain）和 operation。create 用同名键装完整文档，update 给 *_id 和只含改动维度的 proposal。仅改已有资产列属性用 asset_id 和 column_patch，省略 proposal，见 asset-maintenance。
   - 独立批次顶层只放 entries（1–50 项）和 include_candidate。每项是唯一 key 加完整单项参数，如 `{"key":"a","kind":"field","operation":"create","field":{"name":"event_id","semantic_type":"identifier"}}`。只引用已发布定义，同批新定义不能互引。
   - 新字段、领域卡和指标可省略 id。设 include_candidate=true 取回含 id 的 candidate，批次按 key 对应。预检不预留 ID。按路径纠正再检，不重复同错。
2. 正式提交才加非空 rationale 说明改动及影响，附可用 evidence。按对象和结论分条给 source、locator、detail。结构声明用 ddl，原文用 documentation（文件、版本与位置），用户直接说明或澄清用 user，推断用 agent_inference，不能替代核心证据。
   - query_log 按成功的 query_sqlite 调用分条。locator 用库表、条件、分组和返回列名定位，无需抄 SQL。detail 只写该次回执支持的数值与局限，推算注明算法。总行数不能代替各列非空数。不要重构 SQL、混入另一次结果或引用失败、截断未见的内容。缺关键数才补查，否则缩小结论或省略。
   - 单项创建时将返回的 candidate 原样放回同名键，沿用其中的 id。提交前对照成功候选与依据，核准目标、绑定、去重键、筛选值和原值。纠错保留证据，实质修改后重新预检。新资产含新字段时按 asset-maintenance 用 asset、fields、metrics 整包预检和提交，不拆包。其他单项用 submit_field_proposal、submit_metric_proposal、submit_domain_proposal。
   - 多项独立提交用 submit_proposal_batch，给 batch_key，每项含 key、预检主体及理由和证据。按 key 核对部分成功，同会话仅对可重试故障沿用原批键和全部原始条目重试。修改输入须用新批键，仅提交仍需处理的项。
3. 查变更。按单项回执 id 或批次每个成功项的 changeId 逐一调 get_knowledge_change。核对返回的 change.id、目标、dsh_session_id、理由和 evidence。pending 待审，applying 待结算，均未发布。applied 按 review.automatic 区分自动与人工。拒绝、撤回、替代和诊断照实报告。
4. 核实发布。按类型用 get_knowledge 批读当前对象，逐 ID 对照 apply.after 和联合包的 fields_after、metrics_after。一致才按该快照引用。不一致时保留原审批状态，有后续变更依据就核实最新版本，否则报告差异和未知。

收尾用受理 ID 对照已成功回查的 change.id，漏查先补。逐项报告状态，分清未查、缺失和读取失败，不盲目重提。只读对象不算查过变更，受理、审批开关或待审列表为空都不能证明发布。自动审批由所有者控制，不直接改文件或代为审批。
