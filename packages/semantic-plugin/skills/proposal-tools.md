---
name: 提案工具
description: 核对开放变更，直接提交普通更新，预检创建，处理部分失败并核实审批结果。
---
## 提案前核实

- 逐项检查授权、实质差异和依据。预检或直接提交前，对照已有定义与实际候选，含联合成员。只改有据的差异，保留无关内容。同一事实只定义一次，受阻不转写别处。按 semantic-metric-modeling 说明指标用途或必要依赖。核心缺证、冲突未决、依赖未发布或预检未过就暂停相关项，不能用待审、known_issues 或拆包绕过。
- 字段和指标优先用正式名称或 ID。字段名逐字匹配，指标名忽略首尾空白、大小写和 Unicode 规范等价差异。别名先检索。歧义用 id:正式ID 或 name:正式名称。改名或名称复用按原 ID 查授权和 bindings。read_ref 恢复原 ID 和 before，照录的依赖名称也沿用原对象。确需改绑到同名新对象，核实后用 id: 指定。
- 复用有效查证。用 list_knowledge_changes 传 status=open，按 kind 及已知 document_id 查目标和依赖，联合包看 matched_documents。沿 next_cursor 查完相关页，失效重查。只查默认待审、未查完或出错不能证明无变更。追溯用 status=all，必带 kind 和 document_id。按 evidence_sources 定位，原证据用 get_knowledge_change 单查，核对适用成员。
- 检查预检和提交的 warnings。POSSIBLE_DUPLICATE 只提示相似。按 relatedId 读定义，有 changeId 查变更和实际成员。对照来源、粒度、引用、计算和例外，指标沿用 match_metric。相同就复用，有误就修订，确有区别才新建。DUPLICATE_KNOWLEDGE 或 *_UPDATE_NO_CHANGE 停止重提，原变更不算新受理。

## 选择提交方式

- **普通更新默认直接提交**。用 get_knowledge 完整定义的 read_ref（展开时直接选 view=full，摘要无引用），按类型调 submit_field_proposal、submit_metric_proposal、submit_domain_proposal 或 submit_asset_proposal。附顶层 proposal，数组整换，null 移除可选维度。定向列改用 column_patch，只写 name、property、after。省略 kind、operation、目标、before。缺引用先完整读取。
- **创建先预检**。validate_knowledge_candidate 单项传 kind、operation=create 和同名完整文档，非资产可省 id。独立批量顶层只传 entries，每项另带唯一 key。联合包按 semantic-asset-maintenance 单独预检。更新需先查投影时用 read_ref 和补丁。默认省略 include_candidate，只有需要逐项检查规范化全文时才设 true，核对绑定和分配的 ID 用摘要即可。
- **已预检用引用**。核实警告、正式 ID、绑定和关键条件。单项或批量成功项可单提或批提，只传 candidate_ref、理由与可用证据，不重传正文。预检不预留 ID，内容有变重新预检。联合包只用 submit_asset_proposal 整包提交。引用限本执行会话，不交接、不作证据。
- **独立批次**。多项优先 submit_proposal_batch，顶层只传 batch_key 和 entries（1–50 项）。可混合直接更新 read_ref 加一份补丁和已预检 candidate_ref，逐项附 rationale 和适用 evidence。批量预检每项必填 key，提交引用项默认省略 key，以引用为键。显式沿用预检键须匹配原项。禁止重复键、同批依赖或未核实创建。
- **删除失效知识**。仅在获准清理且有确证时使用。先指出哪条原始证据明确证明失效。用户的疑问、猜测和条件式授权不能写成 user 确认。未被引用、名称近似、当前授权或样本看不到均不足以证明失效。只缺有效性证据时，保留原定义并说明需要谁确认什么，停止提交。get_knowledge 传 expand=referenced_by 查直接引用，默认摘要只定位，补读 view=full 核对正文与 read_ref。重复定义先核实并按需完善保留对象，迁移资产列、指标等引用，核实已发布后再另批删除。无替代也可清理确证失效的对象。
- 删除 asset、field、metric、domain 仅用 submit_proposal_batch，即使只有一项。每项传 operation=delete、同会话完整读取回执中原样复制的 read_ref 字符串（r_ 和 12 位数字）、rationale、非空 evidence，可附 key。勿传目标、补丁或 candidate_ref。遇阻断按位置或变更 ID 核实，不能级联。全局自动审批也会直接执行删除。

## 逐条关联证据

非空 rationale 写理由和影响，不粘贴原文或回执。evidence 按对象和断言分条写 source 与 detail。非查询证据用 locator 标出处。ddl 说明结构，documentation 注明文件、版本和位置，agent_inference 不能替代原始依据。user 仅限用户明示，受限建设还须在 confirmed_facts 内，遇 USER_EVIDENCE_SCOPE 交回主会话，勿换来源重提。

业务规则核对适用文档、规则或用户确认。查询不能单独证明码义、值域封闭、成因或计算口径。核心缺证就暂停，自动审批不能补证。

- query_log 核对实际库表、列、粒度、条件和可见结果。只传 source、原 query_ref（q_ 和 12 位数字，保留前导零）与 detail（结论、范围和局限），不传 locator 或 query。系统随变更保存 SQL 与可见结果，按需选列，避免无关敏感数据。总数不代替非空数或逐项对应。截断仅支持可见行，truncated=false 仍可能有 SQL LIMIT。
- 只引用本会话直接支持该项的成功查询。引用失效、权限或快照变化时按需重查或保留未知，不拼接、不手写、不把新结果当历史事实，不为无关证据补跑 SQL。

## 按受理 ID 查漏

1. 创建、更新自动应用且同项 verification.verified=true 才可复用已核实候选和 approved 成员，无需重复读。核实落盘不证明语义正确，纠错仍要验证原问题和正确用法。删除须核对原批准、前像和当前状态，verified=true 且 comparison=deleted 才能确认，不能再引用。查不到对象不能证明删除成功。
2. 跨批按需用 summarize_semantic_changes。缺口用 get_knowledge_change 传 view=verify 和 ids（1–50 个不同变更 ID）。核对目标、会话、状态与 comparison。match 为当前匹配，revised 为有连续修订的旧记录，按 exceptions 的成员与 later 核对后继，旧项不计匹配。unverified 或差异无后继保留未知。批看修改和依据用 view=review。需核对 omitted、原始证据、完整快照或恢复时按 id 单查详情。
3. pending 待审，applying 待结算。遇 applying_changes 也按原 ID 核对。用 get_knowledge 对照批准快照 apply.after、fields_after、metrics_after，按实际成员报告已写、缺失、冲突和未知。未结算整包均不可引用，即使文件已齐。请所有者从「语义工作台 → 变更」继续原决定，勿重提、撤销、审批或自行恢复。
4. 对照受理清单报告自动或人工应用、拒绝、撤回、替代、未查、缺失和读取失败。只读对象、抽查或截断回执不能算逐项核实。receipt_mismatch 保留关联冲突，publication_verified 仅说明落盘一致。目录异常交所有者，不绕查或改文件。

## 纠正与重试

- 明确未受理的参数错误按 key 和路径核对实参与 get_knowledge_schema，区分数字字符串、空串、对象与缺省。混传一次移除多余键。UPDATE_BEFORE_CONFLICT 重读目标和开放变更，逐层核对原值，保留并发修改，用新 read_ref 重算。有依据才纠正一次，预检失败修正后重检。同错停止，报告可见差异和未知，不猜值、换工具试投或断言平台不支持。
- 部分成功、回执不明、引用失效或超时先查原请求、相关开放变更、历史和决定。待审或待结算沿用原 ID。修正输入换新批键，仅提交仍需处理的未受理项。只对可重试故障在同会话用原批键和全部原始条目重放。
