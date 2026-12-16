---
name: 领域知识
description: 查证业务术语、跨对象规则、例外或按业务材料维护领域约定时加载。核对已发布、待审与待结算卡片，判断复用、修订或创建。普通解释只读。
---
## 一张卡回答一个业务问题

若同一范围的核心定义相互矛盾、效力未明，在回复中并列原文定位，先请业务方裁定，停止该卡的预检和提交。即使标注“待确认”也不能把争议登记为 active，不能先提交再询问。

1. 维护前先用 list_pending_changes 传 status=open 查领域卡及相关资产、字段、指标。若 truncated，按 next_cursor 续查或缩小范围。用 get_knowledge_change 按 ID 回查。遇到 applying 或 applying_changes 按 proposal-tools 核对实际落盘情况，报待结算，请所有者从「变更」继续原记录，不重提或报发布。用 search_knowledge 按 domain 检索术语、别名、业务主题，用 get_knowledge 读命中项和 related_cards。核对状态、适用对象、负责人、版本与例外，弃用卡仅作历史线索。结果截断、查不到或读失败不可混为一谈。
2. 按需加载 source-library 核对原文和业务确认。区分生效时间、地域、渠道和排除项。不同范围可分别陈述，同范围矛盾且无法判定效力时并列出处，暂缓冲突部分，只问影响决定的问题。不能从数据频率反推制度。
3. 例如跨门店与客服系统共用的会员冻结规则，有正式说明才适合建卡。单表回填例外归资产，某编码的意义归字段，可执行计算归指标。只问含义时引用依据与未知，不提交。仅维护一张表时不顺带建卡、建指标或润色共享字段。

## 决定是否维护

只有明确要求维护领域约定且有跨对象依据才推进。已覆盖就复用并报 ID，有等价待审就报原变更。相同主题有确证变化时修订原卡，保留仍适用的例外和关联。确属新主题才创建。

按需 get_knowledge_schema 核对 domain。创建传字符串 schema_version "1.0"、title、最多 120 字的 summary、status（active 或 deprecated）和 Markdown 字符串 body，写清定义、适用范围、例外、依据和未决项。related_cards 仅引用已核实的卡 ID。单项创建可省略 id，让宿主预检返回候选后原样沿用。更新用 domain_id 和顶层 proposal，省略 id 与 schema_version，正文或数组有变时完整保留其他内容。

按 proposal-tools 预检，单项用 submit_domain_proposal，操作为 create 或 update。完成时说明复用或改动理由、范围、例外、证据位置和按变更 ID 查到的实际状态。
