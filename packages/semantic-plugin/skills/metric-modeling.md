---
name: 指标建模
description: 解释或维护指标，核实去重键、筛选、公式和依赖，区分度量字段、指标和结果列。
---
## 先确认在计算什么

先核实计算约定适用于哪些对象和场景。单次分析指定的公式只在该范围使用。若仅把同一比率显示成百分数，复用原口径并说明换算，不为展示另建指标。核实结果列实际存储的单位再决定绑定。

盘点指标用 list_knowledge 传 kind=metric。核对已有口径用 get_knowledge 传指标 id 或 ids 和 expand=dependencies，按 via 中的来源和路径检查父指标、公式、原子输入、窗口和筛选，无需逐层抄 ID。truncated 为真时同条件传 next_cursor 给 cursor，失效从首页重查。核对 unresolved，too_large 改用 id 单读，缺失、错误或待结算时不能确认完整口径。

1. 维护先查 list_pending_changes（status=open，含联合包与依赖），用 get_knowledge_change 核实相关 ID，等价待审报原记录。用 search_knowledge 分别检索业务名、别名、来源资产、逻辑字段和相关规则，get_knowledge 读定义与绑定，沿来源和公式逐层读到原子。
2. 原始读数、金额是 Field。只有已证实的计算结果列才绑定 metric_id。逐个输入核对来源表、粒度、统计对象、去重键、单位、时间字段、窗口和筛选与聚合的顺序。合并前核对范围是否重叠，明确缺值对计算的影响，不默认补零或把相加当去重。有库时按需合查键重复、各输入非空数和实际筛选值。列名、少量样本或文本键不同都不能证明业务规则。
3. 例如同一设备一天多条读数，count_rows 统计行，count_distinct 按已确认的设备逻辑键去重。按文本去重只说明键数。复用字段或指标不证明结果表的加工来源，无直接依据省略 upstream。按业务实体筛选还需确认多行状态不一致时的归属。若依据不足或现有契约无法表达关键规则，说明缺口，先处理独立项。

## 选择一种指标结构

用 get_knowledge_schema 读取 metric 概要，按需传 path 查 /calculation、/where 或 /formula 的嵌套约束。用 description 交代已确认的业务范围与单位，不增造顶层键。若同表多个角色共用一个 field_id，核实计算或筛选能否选中所需角色。列备注不能指定公式输入，无法区分时说明缺口，暂停相关指标。

- atomic 用 calculation，核对 row、aggregate 或 window、函数和 operands，输入用 field_id。窗口核实分区、排序和方向。无 where、父级或公式。
- derived 以 parent_metric_ids 引用同一原子根的原子或派生指标。单父必须有本层 where，多父合并继承条件。筛选用逻辑字段，核对 AND、OR、类型和字面量。例如等值条件 {"field_id":"已核实的字段ID","operator":"=","value":{"type":"text","literal":"active"}}，IN 用同类型 literals。无 calculation 或 formula。
- composite 用 formula 表达式树。binary 的 operator、left、right 按运算顺序，metric 叶引用 metric_id，number 的 value 是数字字符串。比率核实分子、分母的人群、时间与粒度是否可比，确认零分母和小数或百分比。例如故障时长占比须用同单位的故障时长除以总时长，不能倒置或用故障次数替代。没有顶层筛选。

## 派生查重与提交

- 联合建档按 semantic-asset-maintenance 整包预检。新成员用正式 ID 或包内唯一的 @短名，计算、父指标、筛选、窗口和公式中沿用对应标识。已发布对象只用正式 ID，提交用整包 candidate_ref。
- 仅来源已发布、可解析的派生草稿调用 match_metric。draft 只含 parent_metric_ids 和可选 where，编辑另传顶层 editing_id 排除自身与下游。条件或来源改变后重查。原子与复合用定义和依赖逐项比较。
- ready 时核对 effective 与 identical，同字段同类型 IN 按集合比较，换序不能另建。业务一致复用原 ID。parents 仅表示可证明的上级，逐项核对 inherited 和 binding 中剩余条件。只有安全绑定、有效范围等价且用户确认才调整父级。无 binding、无命中或 unresolved 不推定等价或不等价，不强行改写。
- 沿每条引用检查缺失、自引和间接循环。待审依赖不能用于独立提交。只在用户明确要求维护且有实质差异时按 semantic-proposal-tools 预检和提交。独立创建预检用 operation=create，metric 包含 name、type 和对应结构。更新用 update、metric_id 和不含身份字段的顶层 proposal，切换类型时清理互斥项。

正式提交用 submit_metric_proposal 传 operation、本会话 candidate_ref、rationale 和可用 evidence，更新另带 metric_id。aliases、parent_metric_ids、conditions、literals、operands、evidence 即使只有一项也用数组，不能包成 item 对象。参数错误按路径纠正，保留原理由和证据，重复同错就停，不换批次试投。

说明可复核口径、依赖、证据与未知。仅解释或无差异时只读结束。
