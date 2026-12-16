---
name: 字段建模
description: 判断表中哪些列能复用已有知识，比较字段定义、跨表绑定和业务语义，识别同名歧义，明确要求维护逻辑字段时核实差异并推进提案。
---
## 逐列核对业务含义

维护前先用 list_pending_changes 传 status=open、kind=field 查字段和联合包，已知 ID 可加 document_id。若 truncated，按 next_cursor 续查或缩小范围。用 get_knowledge_change 回查原 ID。遇到 applying 或 applying_changes 按 proposal-tools 核对实际落盘情况，报待结算，请所有者从「变更」继续原记录，不重提或用于新绑定。

只要求维护某个逻辑字段时，本轮范围仅限该字段。即使发现资产缺列，也只在答复中提示，不预检或提交资产绑定。用户给了业务材料时按已启用目录用 source-library 查证。仅凭状态样本建档时用 text，不填写 enum_values，不能推断封闭值域。

- 先核对源表粒度与取值分布。用 search_knowledge 按表名找资产、按术语和别名找字段及领域规则，用 get_knowledge 按类型和稳定 ID 读相关定义，核对真实来源、列映射与适用场景。
- 用 resolve_knowledge_fields 每批 1–20 项，queries 中每项给唯一 key 和 query，按 key 对齐。检查 match.by 和 bindings。exact 只描述检索命中，binding 只证明其他列曾绑定。多候选逐一核对实体、事件、粒度、单位、币种、编码、枚举、空值和时间口径。读取失败不能算无匹配。
- 复用需要定义和数据相容。例如两表均按同一客户主数据编码，前导零、长度和关联覆盖一致，证据支持复用客户编码 ID。保留文本 007，不因数值转换就等同 7。
- 反例：accounts.state 绑定 account_state，仅查 state 也可能 exact。若 devices.state 取值为在线、离线，表示连接情况，即使错绑通过目录校验也不能复用账户状态。相同数字码也需核实码表。区分已观察取值与完整枚举，勿据此断言未见值非法。
- 无匹配时换业务别名复查。含义明确且没有等价定义才建议新增；单位或码义未知、候选冲突、仅有样本时暂缓并写明最小补证问题。

完成时按物理列列出结论、可复用 ID、定义与数据证据、分歧和未知。仅咨询时停在建议。单表任务按 asset-maintenance 分流，勿提前拆包。明确要求独立维护字段时先查待审及详情，重复或无实质差异即停。按 proposal-tools 预检，单项用 submit_field_proposal，回查实际状态。
