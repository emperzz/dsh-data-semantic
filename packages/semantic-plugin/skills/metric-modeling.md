---
name: 指标建模
description: 解释、核对或维护指标时加载。区分度量字段、结果列和原子、派生、复合指标，查重并核实粒度、筛选、公式和依赖。仅明确要求维护指标时推进提案。
---
## 先确认在计算什么

只读取检索、明确引用或已读定义中出现的依赖 ID。同层同类依赖去重后用 get_knowledge 的 ids 批读，不枚举或猜测 ID。新指标仅在单项或独立 entries 预检时可省略 id，由预检分配。联合包成员必须带 ID。

1. 先用 list_pending_changes 传 status=open 查指标、联合包及依赖，若 truncated，按 next_cursor 续查或缩小范围。用 get_knowledge_change 按 ID 回查相近意图。已有等价待审就报原 ID。遇到 applying 或 applying_changes 按 proposal-tools 核对实际落盘情况，报待结算，请所有者从「变更」继续原记录，不重提或用于新绑定。用 search_knowledge 分别检索业务名、别名、来源资产、逻辑字段和相关规则，get_knowledge 读定义与绑定，沿来源和公式逐层读到原子。
2. 原始读数、金额是 Field。只有已证实的计算结果列才绑定 metric_id，不能见到数值列就建指标。按目录选用来源库、数据探查和字段建模。核实来源表、一行含义、统计对象和去重键、聚合、空值、单位、时间字段、窗口和筛选发生顺序。列名、少量样本或文本键不同都不能证明业务规则。
3. 例如同一设备一天多条读数，count_rows 统计行，count_distinct 按已确认的设备逻辑键去重。不能用行数描述设备数。按业务实体筛选还需确认多行状态不一致时的归属。若依据不足或现有契约无法表达关键规则，说明缺口，先处理独立项。

## 选择一种指标结构

用 get_knowledge_schema 读取 metric 概要，按需传 path 查 /calculation、/where 或 /formula 的嵌套约束。用 description 交代已确认的业务范围与单位，不增造顶层键，也不能靠描述掩盖计算差异。

- atomic 用 calculation，核对 row、aggregate 或 window、函数和 operands，输入用 field_id。窗口核实分区、排序和方向。无 where、父级或公式。
- derived 以 parent_metric_ids 引用同一原子根的原子或派生指标。单父必须有本层 where，多父合并继承条件。筛选用逻辑字段，核对 AND、OR、类型和字面量，IN 用同类型 literals。无 calculation 或 formula。
- composite 用 formula 表达式树。binary 的 operator、left、right 按运算顺序，metric 叶引用 metric_id，number 的 value 是数字字符串。比率核实分子、分母的人群、时间与粒度是否可比，确认零分母和小数或百分比。例如故障时长占比须用同单位的故障时长除以总时长，不能倒置或用故障次数替代。没有顶层筛选。

## 派生查重与提交

- 联合建档按依赖顺序取 ID，先取计算字段、原子指标的 ID，再填入上层指标。如果独立预检只报同包新对象未发布，逐项核对 relatedId，沿用回执 document.id 和原定义参加整包预检。只有整包通过后才按 asset-maintenance 一起提交。
- 仅来源已发布、可解析的派生草稿调用 match_metric。draft 只含 parent_metric_ids 和可选 where，编辑另传顶层 editing_id 排除自身与下游。条件或来源改变后重查。原子与复合用定义和依赖逐项比较。
- ready 时核对 effective 与 identical，同字段同类型 IN 按集合比较，换序不能另建。业务一致复用原 ID。parents 仅表示可证明的上级，逐项核对 inherited 和 binding 中剩余条件。只有安全绑定、有效范围等价且用户确认才调整父级。无 binding、无命中或 unresolved 不推定等价或不等价，不强行改写。
- 沿每条引用检查缺失、自引和间接循环。待审依赖不能用于独立提交。只在用户明确要求维护且有实质差异时按 proposal-tools 预检和提交。独立创建用 submit_metric_proposal，operation 为 create，metric 包含 name、type 和对应结构。预检设 include_candidate 为 true，提交时把返回的 candidate 原样放入 metric，沿用其中的 id。更新用 update、metric_id 和不含身份字段的顶层 proposal，切换类型时清理互斥项。无需用户编写 ID、引用或 YAML。

正式创建补充 rationale 和可用 evidence。aliases、parent_metric_ids、conditions、literals、operands、evidence 即使只有一项也用数组，不能包成 item 对象。参数错误按路径纠正，保留原理由和证据，重复同错就停，不换批次试投。

完成时给出可复核口径、依赖与复用判断、证据、未知和实际变更状态。仅解释或无差异时只读结束。
