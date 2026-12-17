---
name: 字段建模
description: 逐列比较定义和绑定，判断跨表复用与同名歧义，或独立维护指定逻辑字段。
---
## 逐列核对业务含义

只维护逻辑字段时，即使资产缺列也不预检或提交资产。维护前查 list_pending_changes（status=open，kind=field，含联合包），用 get_knowledge_change 核实相关 ID，不重复提案或绑定未发布定义。

- 有库按实际结构和必要分布核对粒度与取值，文档和业务确认按适用范围使用。用 resolve_knowledge_fields 合查列名和有依据的别名，每批 1–20 项，queries 每项给唯一 key 和单个 query。无新证据就停止扩词。
- 按 key 看 match.by 和 bindings。exact 只表示命中，binding 只证明已有绑定。候选或绑定截短按需缩小查询，notes 截短读对应资产。同类候选去重，get_knowledge 传 kind 和 ids 一次读 1–20 个。按 items 的 id 比对完整定义，too_large 改用单读，区分 not_found 和 error。
- 先核实谁的什么事件，再比粒度、单位、币种、编码、空值和时间口径。支付状态与发运进度即使同名同码、只命中一个 exact 也不能共用。复合主键的一列不能当作整键。两处编号文本相同只说明值相同，007 和 7 也不能据此认定是同一或不同实体。
- 同一业务编码可支持字段复用。只有样本而无完整码表或封闭约束的状态用 text，省略 enum_values。示例未覆盖某值不代表该值非法。核心码义、单位或适用对象无法确定时说明缺口，必要时澄清。

说明复用 ID 和依据，含义明确且无等价定义才新增。单表建档按 asset-maintenance 分流，不提前拆包。独立字段有实质变化才按 proposal-tools 预检、用 submit_field_proposal 提交并回查。
