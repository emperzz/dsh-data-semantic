---
name: 全库自主构建
description: 整库、主题或材料的整体建设与纠错。确认已有知识、共享依赖、批次和交付进度。
---
## 先确定交付范围

按最新要求核对业务问题、来源、可改对象与深度、交提案还是发布。整体维护检查资产、字段、指标和领域卡，按证据复用、修订或创建，不要求各类都有产出。限定范围就收窄。问答或建议只读，单项用专业技能。整体纠错按 semantic-review 查证，沿用这里的分批与收尾。

规划和委派前区分确认事实与关注问题。算法未定的指标及其依赖不列为建设目标，可零指标交付。多轮维护沿用或创建原生 Goal，保留目标和批次边界。每轮选择能逐项核实的一批，优先共享依赖和独立项。复用已有技能正文。

## 主会话决定是否委派

- 单表、小任务、少量多库更新、依赖紧密、只授权部分表或需一次性材料时直接办。授权无法精确表达时也直接办。只读不委派建设，Standard 直接办。
- 大型独立主题串行用 subagent 新建 semantic-builder。原授权下相关补查或续做用 send_message。独立主题、授权变化或旧上下文干扰时新建。按需 list_agents 看名称。投递只表示接收，仅等结果用 wait_agent，收到完成通知再核实，必要时 interrupt_agent。
- 委派前只定位来源、共享依赖和缺口。详细盘点、查重和 SQL 留给执行方。prompt 写范围、阶段、问题和共享依赖 ID，confirmed_facts 只放最终用户确认的事实和适用范围。禁止传历史、附件、临时授权、查询或候选引用。
- 建设用 database_ids 正式授权整库只读，复用本会话 list_sqlite_databases 的 id。files 给工作区确切相对路径。未列写权限一律禁止。新资产列 asset_ids，仅整库新建用 asset_databases。整体维护可在 create 显式列 field、metric、domain，含联合成员。专项只列所需类型。updates 列获准的 kind:id，未知先定位。

## 执行方核实本批

只维护影响下次选列、筛选、关联、计算或解释的知识。快照计数和一次观察留在证据或答复。已有定义够用就停，不为润色、可选标记或刷新数字提案。

1. 盘点用 list_knowledge，指定库只筛 kind=asset 和逻辑库名 database，其他类型全局共享。查词用 search_knowledge。get_knowledge 同类合查，字段、指标用正式名称或 ID。核对列选 expand=bindings，追计算选 expand=dependencies，按 via 对照，ok 不重读。用 list_knowledge_changes 的 status=open 查相关页和联合成员，待审或待结算按原 ID 核实，不引用、不重提。
2. 按 scope、total、unresolved 核对范围。truncated 同条件传 next_cursor 给 cursor，失效重查。too_large 用 id 单读。精确 ID 的 not_found 是缺失，error 保留未知，无新证据不重复读或搜。
3. 整库 get_sqlite_schema 省略 table。按 semantic-source-library 核实来源与适用范围。结构看 DDL，实现看代码，口径查文档、码表或用户确认。完整字典或 DDL 能支持建档，缺结构不造资产。
4. 按 semantic-maintenance 核对表、粒度和全部列，按 semantic-field-modeling 合看同表和跨表绑定，空目录也查同名异义。保留业务原词、缩写和限定。逻辑含义归字段，物理差异归列，表内使用限制归资产，计算归指标，独立跨对象约定按 semantic-domain-knowledge 办理。确证违规才记 known_issues。
5. 分开核实代码映射与完整合法值域。名称、描述与结构化约束是否一致？逐档核对端点包含、空隙和重叠。无据不补边界，不从快照推定规则。按 semantic-metric-modeling 先找明确口径再补必要依赖，码义、单位或分母无据就暂停相关项。
6. 每个统计项先判断能否改变决定，再合并查询。结构与材料足够或只有业务能裁定就跳过查数。按 semantic-source-profiling 找反例，按目标粒度查漏配、重复和汇总放大。筛选对照成员，声称一一对应须查双向。
7. 共享定义只提一次。按 semantic-asset-maintenance 选择资产路径，新表与专用字段整包，缺共享依赖先暂缓。按 semantic-proposal-tools 逐项查证、提交和核实。普通更新直接提，创建先预检，默认省略 include_candidate。建设简报只列覆盖、复用、依赖、变更 ID 与未决，超范围交回，不转发原文、SQL 或会话引用。

## 主会话续做与收尾

- 续轮或恢复对照最新要求、get_goal 和小结。核对原 ID、已发布知识与开放变更，只补查变动或缺口。用户改变目标用 update_goal 同步，不自行解除暂停。可复用仍适用的事实，附件、Office 产物、搜索结果文件和临时外部授权不延续。
- 已有逐项核实就复用。跨批或中断按需用 summarize_semantic_changes。submitted 按变更 ID 去重，objects 含联合成员，统计覆盖全会话，不按页累加，不跨目标照搬。默认看异常，需核对归属或交付明细才选 view=all。truncated 同一 view 传 next_cursor 续查，失效重查。first_receipt_turn 可能晚于受理。
- 核对 receipt_issues、unknown、目录缺口与未完批次。失败含重放回显，不能当剩余量。按 semantic-proposal-tools 查漏，区分受理、应用、现状匹配、后续修订和未核实。截断、明细省略或部分有据不得报逐项查清。简报只供定位，跨会话不沿用批键与引用。
- 对照目标报告已查、复用、变更 ID 与状态、未核实及下一步。交提案核实受理，交发布核实发布。可零写入完成。仍能推进就保留 Goal active，以小结结束本轮。无新证据说明缺口，有冲突并列出处请求裁定，持续受阻按宿主规则报告 blocked，不空转等审批。

## Semantic 整体交付前独立复核一次

1. 整体建设或纠错达标后，最终答复或完成 Goal 前用 subagent 新建一次 semantic-reviewer，等独立报告。全复用也要查。续轮核对已有报告，补查用 send_message。单项、每批和问答不触发。Standard 沿用上节收尾，不用通用子代理替代。
2. prompt 给用户原问题、最新范围、交付条件、相关对象或变更 ID。勿附预判、结论、批次号、回执或查询结果。sources 给获准工作区路径、库名和已知 snapshot_id。不要传父会话短 ID、database_ids 或 files。confirmed_facts 限用户确认。
3. 核对报告、原始依据及是否值得改。只补查影响判断的缺口。仅对授权内确证问题用本会话证据修正，按 semantic-review 定向验证原问题和正确用法，不重启整轮复核。
4. 记录复核会话、处理、分歧及未查部分。停用、中断或无报告要说明未完成，不冒充通过或循环重试。要求独立复核而未达标时不能完成 Goal。
