---
name: 提案工具
description: 核对开放变更，直接提交普通更新，预检创建，处理部分失败并核实审批结果。
---
## 判断是否提案

提案前逐项核对写入授权和实质差异，批次也一样。可查证不代表可改。获准库表能核实且影响写入的先查证。对照来源检查候选的定义、备注和用法，不能扩大范围、颠倒条件或把可能写成必然。保留无关信息，省略无据的成因、别名等补充。核心缺证、冲突未决、依赖未发布或预检失败时，停止相关项，不能用 known_issues、待审或拆包绕过。

字段和指标在 id、ids、document_id、更新目标和依赖中优先用已发布的正式名称，也支持 ID。字段名逐字匹配，指标名忽略首尾空白、大小写和 Unicode 规范等价差异。别名、模糊词先检索。名称与 ID 冲突时用 `id:正式ID` 或 `name:正式名称` 消歧。改名和名称复用后用原 ID 追溯，核对 bindings 和当前授权。读取中的依赖名称可用于对应 before，其他原值逐字保留。

维护开始用 list_knowledge_changes 传 status=open 查待审和待结算。复用本次已查结果，按 kind、document_id 查目标和依赖，未知目标就按类型查，联合包看 matched_documents。truncated 为 true 则按原筛选把 next_cursor 传给 cursor，或缩小范围重查。游标失效从首页重查。未查完、只查默认待审、读取失败或搜索为空都不能证明没有相关记录。多个相关 ID 先按下文批查，需原记录再按 id 查详情，保留原会话归属。

追溯已有定义用 list_knowledge_changes 传 status=all、kind 和 document_id，不能替代开放变更查询。按 evidence_sources 找相关变更，用 get_knowledge_change 传变更 id 查原证据。对照实际批准内容与现状，整包证据未必适用于每个成员。不要跨会话提交旧 query_ref。

遇到 applying 或 applying_changes 时，用 get_knowledge 核对现状与已保存快照。同类成员按 ids 批读，按 id 逐项核实，too_large 改用单读，error 不能算缺失。联合包以 fields_after、metrics_after 为准，不计已移除草稿。报告原 ID、待结算、实际已写入或缺失的对象、冲突及无法确认项。请所有者从「语义工作台 → 变更」按原决定继续。整包未结算时，即使文件完整也不能把任一成员报作已发布，不重提、撤销、批准或自行恢复。

预检和提交都要看 warnings。POSSIBLE_DUPLICATE 仅提示文本相似。按 relatedId 用 get_knowledge 查已发布定义，有 changeId 则用 get_knowledge_change 查原变更和实际成员。对照来源、粒度、计算、引用、数字和例外，业务相同就复用，已有定义需修正就更新，确有区别才新建并说明依据。相似度不能证明业务等价，保留 match_metric 的口径核对。遇到 DUPLICATE_KNOWLEDGE 或 *_UPDATE_NO_CHANGE 时停止重复提交，不换 ID 或请求键重试，不把关联的原变更当成本次受理结果。

预检或直接提交前，逐项核对新增或改变的结论（含联合包成员和批量更新）。同一事实只在负责对象完整定义，原处受阻不转写他处。指标按 semantic-metric-modeling 说明业务目标，若是必要依赖就注明服务于哪个指标。

## 选择提交方式

- 普通更新直接提交和按需预检都要在 proposal 旁传同键的 before，逐项复制 get_knowledge 完整定义中对应的原值，缺省用 JSON null。首次加别名时可传 `"before":{"aliases":null},"proposal":{"aliases":["支付结果"]}`。数组和对象按整体核对。用 candidate_ref 时不另传 before。
- **普通更新默认直接提交**。核实授权、证据、差异和已发布依赖后，多项独立更新优先一次 submit_proposal_batch。只有一项时，submit_field_proposal、submit_metric_proposal、submit_domain_proposal 传 operation=update、对应 *_id 和只含变化维度的 proposal。submit_asset_proposal 传 asset_id 和 proposal，定向修改已有列属性改用 column_patch，每项写齐 name、property、before、after，原值缺省用 JSON null，见 semantic-asset-maintenance。单项提交不传 kind，资产单项按 asset_id 区分更新与创建，可省略 operation。
- **创建先预检**。validate_knowledge_candidate 只读。单项给 kind（asset、field、metric、domain）、operation=create 和同名键下的完整文档。新字段、领域卡和指标可省略 id。含新字段的新资产按 semantic-asset-maintenance 整包预检，不拆分。更新需看规范化结果时才预检，传 kind、operation=update、目标和补丁，include_candidate=true 返回全文。
- **已预检用引用**。先核实 warnings、正式 ID、绑定、去重键、筛选值和原值。成功预检不预留 ID。单项提交用本执行会话 candidate_ref 代替正文或补丁，保留 operation 和目标规则。更新沿用原目标或已核实的 ID，引用绑定原身份，不能换目标或拆分重传。资产创建用 submit_asset_proposal 提交单项或整包引用。实质修改重新预检。不借用父子会话引用。
- **独立批次**。仅将需预检的独立项放入预检 entries，顶层另可带 include_candidate。每项须有唯一 key、kind、operation 和单项预检参数。不得依赖同批未发布对象。
  - submit_proposal_batch 顶层只传 batch_key 和 entries（1–50 项）。可混合直接更新和已核实的预检项。直接更新带 key、kind、operation=update、目标和补丁（普通补丁带 before）。引用项只传批量预检原 key 和对应 candidate_ref，不传 kind、operation 或正文，不能借用单项引用。两种项都要另附理由和可用证据。未通过预检或相似提示未核实的创建不随批试投。

## 理由与证据

按需用 get_knowledge_schema 传 kind 看概要，传 path 查约束、view=example 看示例，确需完整契约才用 view=full。

正式提交时加非空 rationale 说明改动及影响，附可用 evidence。按对象和结论分条给 source 和 detail。非查询证据用 locator 标明出处。结构声明用 ddl，原文用 documentation（文件、版本与位置），用户直接说明或澄清用 user，推断用 agent_inference，不能替代核心证据。

- 业务规则须有适用的业务文档、明确规则或用户确认。DDL 说明声明，代码说明实现。查询可证明快照观察或提供反例，不能单独证明码义、约束、成因或计算口径。确认只覆盖明确所指。无据补充及其反面都省略，核心缺证暂停相关项，不能换来源标签或交给自动审批兜底。
- query_log 只引用直接支持结论的成功查询。核对库表、列、粒度、条件和可见结果。按组计数不能证明逐项对应。每条引用原样复制 q_ 和 12 位数字（保留前导零），不要用预检的 candidate_ref 或猜改数字。用 `{"source":"query_log","query_ref":"回执中的原值","detail":"支持的结论与适用范围、局限"}`。不要填 locator 或 query。系统自动保存实际 SQL 和返回给你的结果，按需选列，避免引用无关敏感数据。rationale 写改动和影响，不重复粘贴候选、原文或查询回执。总行数不能代替各列非空数，推算注明算法。工具截断仅支持可见行，truncated=false 也可能有 SQL LIMIT。
- 引用无效、会话不可查、权限或快照变化时保留未知。在获准范围内按需重新查证，沿用原请求重试先查受理状态。不要拼接回执、改作手写、把新结果当历史事实，或为不依赖查询的证据额外执行 SQL。

## 处理回执

- 明确未受理的参数错误按 key 和路径对照契约与可见实参，检查值和 JSON 类型。保留有效理由、证据及其他正确参数，有依据才纠正一次。预检错误纠正后重新预检。
- UPDATE_BEFORE_CONFLICT 先重读目标及开放变更。沿报错路径逐层比对最新原值和传出的 before，例如 `"literal":""` 与 `"literal":{}` 不同。保留并发修改，按最新原值重算补丁，旧引用不能复用。
- 同错仍在就停止该项，说明路径、期望类型、实际可见差异和未确认处。看不到实参就明说，不猜原值、不换工具试投、不另建重复定义绕过，也不据此断言平台不支持。
- receipt_mismatch 表示提交关联冲突。核对原请求与变更详情，报告未核实。即使 publication_verified=true 也只能证明落盘一致。目录未核实按诊断报告缺口，请所有者核对，勿绕查或改写知识文件。
- 部分成功逐项核对。修正输入用新批键，仅提交仍需处理的项。回执不明、引用失效或重试先查原请求、开放变更、历史和原决定。只对可重试故障在同会话用原批键和全部原始条目重放。引用失效且确认未受理，仍有必要时在本会话重新查证和预检。
- 按单项 id 或批次各成功项 changeId 对照 verification.id。自动应用且 verified=true 表示程序已按本会话、目标、决定和批准快照核实落盘，approved 给出可用的主体和成员 ID。复用已核实候选，无需重复查变更或重读全部对象。预检检查契约，发布验证检查落盘一致，语义纠错仍需按原问题和正确用法定向验证。
- 续轮、超时或未决先核对当前状态。Semantic 主会话跨批按 semantic-build 用 summarize_semantic_changes，已有有效核实无需逐页展开正常项。缺口用 get_knowledge_change 传 view=verify 和 ids（1–50 个不同变更 ID），核对 id、目标、dsh_session_id、理由和 evidence。pending 待审，applying 待结算，均未发布。applied 按 review.automatic 区分自动与人工。拒绝、撤回、替代和诊断照实报告。
- too_large、detail_required、编辑批准、恢复或需要理解完整内容时，用 id 查单条详情，按需用 get_knowledge 读对象，核对 apply.after、fields_after、metrics_after。different 保留原审批状态，按 later 核实后续变更，无依据时说明原因未知。verified=false 不直接引用。

收尾对照受理 ID 查漏，报告逐项状态，分清未查、缺失和读取失败。只读对象不算查过变更，受理、审批开关或待审列表为空都不能证明发布。自动审批由所有者控制，不直接改文件或代为审批。
