---
name: 全库自主构建
description: 主会话组织整库、主题或材料的整体建设与纠错，安排共享依赖、批次和交付验收。
---
## 先确定交付范围

按最新要求核对业务问题、来源、可改对象与深度、交提案还是发布。整体维护检查资产、字段、指标和领域卡，按证据复用、修订或创建，不要求各类都有产出。限定范围就收窄。问答或建议只读，单项用专业技能。整体纠错按 semantic-review 查证，沿用这里的分批与收尾。

规划和委派前区分明确口径与关注问题。整体维护主动找有据的统计目标，包括只定义一次的简单计数。算法未定的指标不列为建设目标，不为猜测的公式补依赖。多轮维护沿用或创建原生 Goal，保留目标和批次边界。每轮选能逐项核实的一批，优先共享依赖和独立项。

## 主会话决定是否委派

- 单表、小任务、少量多库更新、依赖紧密、只授权部分表或需一次性材料时直接办。授权无法精确表达时也直接办。只读不委派建设，Standard 直接办。
- 大型独立主题串行用 subagent 新建 semantic-builder。原授权下相关补查或续做用 send_message。独立主题、授权变化或旧上下文干扰时新建。按需 list_agents 看名称。投递只表示接收，仅等结果用 wait_agent，收到完成通知再核实，必要时 interrupt_agent。
- 委派前只定位来源、共享依赖和缺口。执行方按任务自选技能，负责详细盘点、查重和查证。prompt 写范围、阶段、问题和共享依赖 ID，confirmed_facts 只放最终用户确认的事实和适用范围。不传技能正文、历史、附件、临时授权或会话引用。
- 建设用 database_ids 正式授权整库只读，复用本会话 list_sqlite_databases 的 id。files 给工作区确切相对路径。未列写权限一律禁止。新资产列 asset_ids，仅整库新建用 asset_databases。整体维护可在 create 显式列 field、metric、domain，含联合成员。专项只列所需类型。
- 只定位对象时用 get_knowledge 的 expand 加 view=ids，核对各页 items、exceptions 和 applying_changes。可达不代表获准修改，尤其注意共享对象。updates 只列授权内确需更新或删除的 kind:id，执行方自行读完整定义。清理须有授权和失效依据，按 semantic-proposal-tools 办理。

## 核对本批交付

- 覆盖范围。盘点用 list_knowledge，指定库筛 kind=asset 和 database，其余类型全局共享。查词用 search_knowledge，用 get_knowledge 同类合查。expand=references 查列绑定等引用，expand=referenced_by 查影响，默认一层摘要。核实定义直接用 view=full，追计算同时传 recursive=true，复用完整定义。按 scope、total、unresolved 核对缺口，truncated 同条件传 next_cursor 续查，失效重查。用 list_knowledge_changes 查 status=open 和联合成员，待审或待结算按原 ID 核实，不引用、不重提。
- 是否值得改。只补影响选列、筛选、关联、计算或解释的实质差异。完整字典或 DDL 可支持建档，缺结构不造资产。按 semantic-maintenance 核对表粒度和全部列，按 semantic-field-modeling 比较同表和跨表绑定。保留原词、缩写和限定，逻辑含义归字段，表内差异归资产，计算归指标，跨对象约定按 semantic-domain-knowledge 核实。
- 依据是否充分。分查码义和完整值域，对照名称、描述、结构化约束和区间端点。按 semantic-metric-modeling 核实口径和必要依赖。只对能改变判断且数据可验证的缺口按 semantic-source-profiling 查反例，留意关联方向和汇总粒度。快照计数留在证据或答复。
- 依赖是否就绪。共享定义只提一次，核实发布后再引用。按 semantic-asset-maintenance 将新表与专用字段整包办理，缺共享依赖先暂缓。按 semantic-proposal-tools 逐项提交和核实，普通更新直接提，创建先预检。

## 主会话续做与收尾

- 续轮或恢复对照最新要求、get_goal 和小结。核对原 ID、已发布知识与开放变更，只补查变动或缺口。用户改变目标用 update_goal 同步，不自行解除暂停。可复用仍适用的事实，附件、Office 产物、搜索结果文件和临时外部授权不延续。
- 已有逐项核实就复用。跨批或中断按需用 summarize_semantic_changes。submitted 按变更 ID 去重，published 仅计现状匹配，revised 为后续连续修订的旧版，delete 计删除提案，deleted 计已核实删除。objects 含联合成员，统计覆盖全会话，不按页累加，不跨目标照搬。默认看异常，查归属、后继 later 或交付明细用 view=all。truncated 同一 view 传 next_cursor 续查，失效重查。first_receipt_turn 可能晚于受理。
- 核对 receipt_issues、unknown、目录缺口与未完批次。失败含重放回显，不能当剩余量。按 semantic-proposal-tools 查漏，区分受理、应用、现状匹配、后续修订和未核实。截断、明细省略或部分有据不得报逐项查清。简报只供定位，跨会话不沿用批键与引用。
- 整体交付从用户和材料明确的统计口径反查遗漏。区分复用、修订、新建、等价待审和临时组合，说明受阻原因和未查范围。授权内能补就补，已有定义覆盖或缺少依据时可以不新增指标。
- 报告变更 ID 与状态、未核实及下一步。交提案核实受理，交发布核实发布。可零写入完成。仍能推进就保留 Goal active，以小结结束本轮。共用一个未决选择时合并出处和影响请求裁定，持续受阻按宿主规则报告 blocked，不空转等审批。

## Semantic 整体交付前独立复核一次

1. 整体建设或纠错达标后，最终答复或完成 Goal 前用 subagent 新建一次 semantic-reviewer，等独立报告。全复用也要查。续轮核对已有报告，补查用 send_message。单项、每批和问答不触发。Standard 沿用上节收尾，不用通用子代理替代。
2. prompt 给用户原问题、最新范围、交付条件、相关对象或变更 ID。勿附预判、结论、批次号、回执或查询结果。sources 给获准工作区路径、库名和已知 snapshot_id。不要传父会话短 ID、database_ids 或 files。confirmed_facts 限用户确认。
3. 核对报告、原始依据及是否值得改。只补查影响判断的缺口。仅对授权内确证问题用本会话证据修正，按 semantic-review 定向验证原问题和正确用法，不重启整轮复核。
4. 记录复核会话、处理、分歧及未查部分。独立复核无法启动、中断或无报告要说明未完成，不冒充通过或循环重试。要求独立复核而未达标时不能完成 Goal。
