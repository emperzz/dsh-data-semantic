---
name: 提案工具
description: 处理开放变更、预检、提交、部分失败与按变更 ID 核实审批结果。
---
## 预检、提交与回查

预检前逐项核对写入授权和实质差异，批次也一样。可查证不代表可改。获准库表能核实且影响写入的先查证。对照来源检查候选的定义、备注和用法，不能扩大范围、颠倒条件或把可能写成必然。保留无关信息，省略无据的成因、别名等补充。核心缺证、冲突未决、依赖未发布或预检失败时，停止相关项，不能用 known_issues、待审或拆包绕过。

维护开始用 list_pending_changes 传 status=open 查待审和待结算。复用本次已查结果，按 kind、document_id 查目标和依赖，没有 ID 就按类型查，联合包看 matched_documents。truncated 为 true 则按原筛选把 next_cursor 传给 cursor，或缩小范围重查。游标失效从首页重查。未查完、只查默认待审、读取失败或搜索为空都不能证明没有相关记录。多个相关 ID 先按第 4 步批查，需原记录再按 id 查详情，保留原会话归属。

需要追溯已有定义时，用 list_knowledge_history 传 kind 和 document_id，按 evidence_sources 找相关变更，用 get_knowledge_change 传变更 id 查原证据。对照实际批准内容与现状，整包证据未必适用于每个成员。不要跨会话提交旧 query_ref。

遇到 applying 或 applying_changes 时，用 get_knowledge 核对现状与已保存快照。同类成员按 ids 批读，按 id 逐项核实，too_large 改用单读，error 不能算缺失。联合包以 fields_after、metrics_after 为准，不计已移除草稿。报告原 ID、待结算、实际已写入或缺失的对象、冲突及无法确认项。请所有者从「语义工作台 → 变更」按原决定继续。整包未结算时，即使文件完整也不能把任一成员报作已发布，不重提、撤销、批准或自行恢复。

预检和提交都要看 warnings。POSSIBLE_DUPLICATE 仅提示文本相似。按 relatedId 用 get_knowledge 查已发布定义，有 changeId 则用 get_knowledge_change 查原变更和实际成员。对照来源、粒度、计算、引用、数字和例外，业务相同就复用，已有定义需修正就更新，确有区别才新建并说明依据。相似度不能证明业务等价，保留 match_metric 的口径核对。遇到 DUPLICATE_KNOWLEDGE 或 *_UPDATE_NO_CHANGE 时停止重复提交，不换 ID 或请求键重试，不把关联的原变更当成本次受理结果。

1. get_knowledge_schema 只传 kind 看概要，按需传 path 查约束、view=example 看示例，确需完整契约才用 view=full。validate_knowledge_candidate 只读。
   - 单项给 kind（asset、field、metric、domain）和 operation。create 用同名键装完整文档，update 给 *_id 和只含改动维度的 proposal。仅改已有资产列属性用 asset_id 和 column_patch，省略 proposal，见 semantic-asset-maintenance。
   - 独立批次顶层只放 entries（1–50 项）和可选的 include_candidate。每项是唯一 key 加完整单项参数，如 `{"key":"a","kind":"field","operation":"create","field":{"name":"event_id","semantic_type":"identifier"}}`。只引用已发布定义，同批新定义不能互引。
   - 新字段、领域卡和指标可省略 id。成功预检返回 document.id 和本会话 candidate_ref，按 key 核对独立项。默认省略全文，需看规范化结果时才设 include_candidate=true。预检不预留 ID。按路径纠正再检，不重复同错。
2. 正式提交才加非空 rationale 说明改动及影响，附可用 evidence。按对象和结论分条给 source 和 detail。非查询证据用 locator 标明出处。结构声明用 ddl，原文用 documentation（文件、版本与位置），用户直接说明或澄清用 user，推断用 agent_inference，不能替代核心证据。
   - query_log 按本会话每次成功的 query_sqlite 分条，用 `{"source":"query_log","query_ref":"回执中的原值","detail":"支持的结论与适用范围、局限"}`。不要填 locator，程序按实际查询生成定位，对简单 COUNT 自动附上计数。无需抄 SQL 或这些数字。rationale 写改动和影响，不重复粘贴候选、原文或查询回执。总行数不能代替各列非空数，推算注明算法。工具截断仅支持可见行，truncated=false 也可能有 SQL LIMIT。
   - 引用无效、会话不可查、权限或快照变化时保留未知。在获准范围内按需重新查证，沿用原请求重试先查受理状态。不要拼接回执、改作手写、把新结果当历史事实，或为不依赖查询的证据额外执行 SQL。
   - 核准目标、绑定、去重键、筛选值和原值后，用本执行会话的 candidate_ref 代替文档和补丁。submit_field_proposal、submit_metric_proposal、submit_domain_proposal 另带 operation，更新还带对应 *_id。submit_asset_creation、submit_asset_import 不传 operation，submit_asset_update 要带 asset_id。例 `{"operation":"create","candidate_ref":"预检原值","rationale":"按订单字典登记","evidence":[{"source":"documentation","locator":"订单字典 §2"}]}`。联合包不拆分。不得混入正文或用候选引用代替 query_ref。
   - 引用不明、重试或丢失回执先查开放变更、历史与原决定。未受理且仍需改动，核实依据并在本会话重新预检。实质修改必须重新预检，不借用父子或其他会话的引用。
   - 多项独立提交用 submit_proposal_batch，给 batch_key，每项只给预检原 key、该项 candidate_ref、rationale 和可用 evidence，不能换键或借用单项引用。按 key 核对部分成功，同会话仅对可重试故障沿用原批键和全部原始条目重试。修改输入须用新批键，仅提交仍需处理的项。
3. 核对提交。按单项 id 或批次各成功项 changeId 对照 verification.id。自动应用且 verified=true 表示程序已按本会话、目标、决定和批准快照核实落盘，approved 给出可用的主体和成员 ID。复用已核实候选，无需重复查变更或重读全部对象。预检检查契约，发布验证检查落盘一致，业务结论与实际用法另按依据核实。
4. 续轮、超时、未决、缺少核实或出现异常时，用 get_knowledge_change 传 view=verify 和 ids（1–50 个不同变更 ID），按顺序核对 id、目标、dsh_session_id、理由和 evidence。pending 待审，applying 待结算，均未发布。applied 按 review.automatic 区分自动与人工。拒绝、撤回、替代和诊断照实报告。
5. too_large、detail_required、编辑批准、恢复或需要理解完整内容时，用 id 查单条详情，按需用 get_knowledge 读对象，核对 apply.after、fields_after、metrics_after。different 保留原审批状态，按 later 核实后续变更，无依据时说明原因未知。verified=false 不直接引用。

收尾用受理 ID 对照提交内核实或回查的 ID，漏查先补。逐项报告状态，分清未查、缺失和读取失败，不盲目重提。汇总按变更 ID 去重并以最新状态计数，按对象类型和 ID 另计涉及对象，区分创建和后续更新。不能核全时只报已核实部分。只读对象不算查过变更，受理、审批开关或待审列表为空都不能证明发布。自动审批由所有者控制，不直接改文件或代为审批。
