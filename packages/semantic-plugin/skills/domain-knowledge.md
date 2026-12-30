---
name: 领域知识
description: 查证或维护业务定义、跨对象约定和例外。核对来源效力，判断复用、修订或创建领域卡。
---
## 一张卡回答一个业务问题

只要求维护业务定义时，材料里的表和字段是背景，不另行预检或提交。单表特例归资产，编码含义归字段，可执行计算归指标。已有定义可直接引用，不汇编其他对象的说明。原对象更新受阻就报告未完成，不改写到领域卡。仅解释时引用依据和未知即可。

1. 维护先查 list_knowledge_changes（status=open，kind=domain），按相关 ID 用 get_knowledge_change 核实。盘点用 list_knowledge 传 kind=domain 查完各页，查术语、别名和主题用 search_knowledge。用 get_knowledge 传 expand=references 和 view=full 读命中卡及直接关联的 related_cards，查多层时加 recursive=true。反查哪些卡引用它用 expand=referenced_by。结合正文核实适用范围和状态，弃用卡仅作历史线索。
2. 按 semantic-source-library 核对原文或业务确认，比较版本、生效时间、地域、渠道、例外与优先级。适用范围不同时分别说明。若只差同一范围内哪条规则生效，查表和统计分布无法裁定，就此停止查库。并列出处，中立询问以哪条为准，不凭文件名或数据频率推荐一方。未决时不预检或提交该卡，也不提供虚构的卡片状态。
3. 只写有据的跨对象约定和会改变判断的差异，个案编号和当次统计留在证据里。单份报表、多表取值相符或重复引用不能独立确立通则。分别按摘要和正文使用，适用对象、粒度、条件和例外是否一致？摘要放不下的限制要指向正文。已覆盖复用原 ID，等价待审报原变更。确证变化修订原卡，保留适用的例外与关联。新主题才创建。

按需查 domain 契约。创建传 title、最多 120 字的 summary、status（active 或 deprecated）和 Markdown 字符串 body，写清定义、范围、例外与依据。related_cards 仅用已核实的卡 ID。更新用 read_ref 和顶层 proposal，省略 id，正文或数组有变时保留其他内容。按 semantic-proposal-tools 办理并核验结果。
