---
name: 全库自主构建
description: 整库、主题或材料的整体建设与纠错。确认已有知识、共享依赖、批次和交付进度。
---
## 先确定交付范围

按最新要求列出业务问题、可查来源、可改对象与深度、交付提案还是发布。“全库”限定查证范围。只有用户明确要求才维护指标或业务规则。只问分析或建议就只读。单表、单项按对应技能办理。整体纠错按 semantic-review 核实问题和影响，沿用这里的批次与交付流程。

主会话对预计多轮的任务沿用或创建原生 Goal，遵守用户指定的批次边界。每轮选能逐项核实的一批，先处理共享依赖和能独立推进的工作。当前上下文已有有效技能正文就直接用，专业技能按需加载。

## 主会话决定是否委派

- 单表、小任务、少量多库更新或依赖紧密时直接办理。根据实际查证量和上下文判断，库数不决定批数。只授权部分表、需一次性材料或授权无法准确表达也直接办。
- 大型独立主题可隔离大量查证细节时，Semantic 主会话按库或主题串行调用 maintain_semantic_batch，等回执再安排下一批。问答、只读和仅复核不委派建设。Standard 直接办，不用通用子代理替代。
- 委派前只做授权定位、共享依赖和缺口判断。复用已知目标和发现 ID，必要时用 list_sqlite_databases 或定位工作区文件。详细盘点、查重和 SQL 留给执行方。已有信息足以限定目标时，主会话不先做一遍。
- scope 写范围、阶段、问题与共享依赖 ID，confirmed_facts 只写用户确认的业务事实。database_ids 每个授予整库只读，files 给工作区确切相对路径。禁止传会话、附件、外部授权、查询回执或候选。
- 省略写入授权即禁止。新资产给 asset_ids，仅整库新建用 asset_databases 指定逻辑库。create 列可新建的 field、metric、domain，含联合成员。updates 只列获准修改的 kind:id，未知目标先定位。

## 执行方核实本批

建设子会话只执行本节。主会话负责 Goal、委派、澄清和交付。

1. 核对已发布知识和 list_pending_changes 的 status=open 相关页，含联合成员。相关待审和待结算依赖用 get_knowledge_change 按原 ID 核实后交接。已知对象 ID 直接 get_knowledge，同类可传 ids。核对列用资产 expand=bindings，追计算用 expand=dependencies，按 via 看绑定和引用。ok 已含完整定义，未变化不另读。查词用 search_knowledge，需要列全才用 list_knowledge 按 kind 盘点，指定库资产传逻辑库名 database，字段、指标、领域卡全局共享。
2. 盘点和展开按 scope、total、unresolved 核对范围，truncated 时同条件传 next_cursor 给 cursor，失效从首页重查。too_large 用 id 单读。精确 ID 的 not_found 表示缺失，error 按诊断保留未知。无新线索停止重复读或搜该对象，有新证据再在授权内核对替代定义。
3. 有库按 semantic-source-profiling 核实真实结构及必要数据。整库 get_sqlite_schema 省略 table，复用已查结果。材料按 semantic-source-library 核实出处、版本与例外。完整 DDL 或字典可独立支持建档，只有业务说明时推进有依据的定义。缺结构不造资产，缺规则不猜口径。
4. 表和字段按 semantic-maintenance 核对表或视图、全部列、粒度和绑定。即使目录为空也按 semantic-field-modeling 合看同表和跨表相关列，再逐列判断共享与同名异义。指标、规则按需用 semantic-metric-modeling、semantic-domain-knowledge。采用实际业务用语，在名称、aliases 或描述中保留来源中便于识别的术语、缩写和限定。已有定义满足就复用。不为润色、可选标记或快照变化写入。只有确证违规或出错才记 known_issues。
5. 对照来源核实候选、条件和例外，反例涉及的其他对象一并检查。保留正确知识，核心缺证或冲突只暂停相关项。共享定义只提一次，待审或待结算保留原 ID，不引用、不重提。按 semantic-asset-maintenance 选资产路径，新表和专用新字段整包办理，缺共享依赖就整项暂缓。
6. 提案时按 semantic-proposal-tools 办理。已查证且依赖满足的普通更新直接提交，创建先预检。用本执行会话的 query_ref、candidate_ref，逐项核实回执。
7. 建设子会话用 structured_output 结束。简报覆盖、复用、依赖和未决，四项合计限 2 KiB。程序附变更 ID 与状态，不抄回执或引用。

## 主会话续做与收尾

- 对照目标核实覆盖。建设回执的 changes 是提交，checks 仅回查。applied 且 verified=true 才确认批准内容与现状一致。notes 只给线索，零记录或 needs_recheck=false 都不证明完成。复用项按已有定义核对，证据已足可零写入结束。details_omitted 仅省略对象或成员，需要时按 ID 补查。needs_recheck 时定位缺口，勿整批重查或重送。
- 简单任务已有逐项核实结果就直接用。跨批、续轮或中断时，Semantic 主会话按需用 summarize_semantic_changes 核实本会话。submitted 按变更 ID 去重，objects 含联合成员。统计覆盖所有轮次，不按页累加。默认只列异常和待办，truncated 时沿同一 view 传 next_cursor 续查，失效重查。只为核对目标归属、对象或交付所需明细用 view=all。first_receipt_turn 可能晚于受理，跨目标不能照搬会话总数。
- 核对 receipt_issues、unknown、目录缺口和未完批次。失败含重放回显，不能当剩余量。交接 truncated 表示记录不全。缺回执、错配、未决或 detail_required 按需核对原 ID、相关开放变更及历史。publication_verified 只证明落盘一致。先查清受理再决定剩余工作，不跨会话沿用批键或引用。
- 续轮、压缩或恢复后先对照最新要求、get_goal 和小结，按原 ID 核实相关已发布知识和开放变更现状，补查已变或不明部分。用户明确改目标时用 update_goal 同步，不自行解除暂停。只复用可追溯且仍适用的事实，附件、Office 产物、搜索结果文件及一次性外部授权不延续，需重读时按本轮授权查证或请求补件。
- 按目标报告已查范围、复用、准确的变更 ID 与状态、未核实项和下一步。交提案核实受理，交发布核实发布。仍有可推进批次就保持 Goal active，以小结结束本轮。无新证据可推进时说明缺口，业务冲突并列出处请用户裁定，持续受阻按宿主规则报告 blocked，不空转等审批。

## Semantic 整体交付前独立复核一次

1. 达到整体建设或纠错交付条件后，最终答复或完成 Goal 前调用一次 review_semantic_build，等待报告。全复用也要查。单项、每批和问答不触发，续轮先核对已有报告。Standard 沿用上一节的收尾流程，不用通用子代理替代。
2. scope 用用户原问题，补最新范围、要求交提案还是发布、相关对象或变更 ID。保留全部需核实的问题，勿附答案。省略批次号、回执、查询结果（含行数、分布、样例）、建设结论和预判。sources 限获准库和工作区材料，confirmed_facts 限用户确认事实。
3. 核对报告与原始依据。仅对获准且确证的问题按流程修正，用本会话证据，按 semantic-review 定向验证原问题和正确用法，不重启整轮复核。
4. 记录复核会话、处理、分歧及未查部分。停用、中断或无报告明确说明未完成，不冒充通过或循环重试。用户要求独立复核而未达标时不能完成 Goal。
