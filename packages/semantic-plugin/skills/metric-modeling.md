---
name: 指标建模
description: 回答指标问题、解读业务 SQL 或维护计算口径时加载。区分可复用定义、临时筛选和待确认的假设。
---
## 先确认在计算什么

普通问答只读。优先采用适用的已发布定义。知识未覆盖的部分，可用获准数据合理推断并明示假设，或并列不同算法及影响。关键条件无法合理确定或规则冲突未决时再澄清。只查相关定义，不例行盘点。

区分明细和汇总。明细按资产粒度和列绑定解释，不套用同名汇总指标。单次分析的假设和参数只用于本次回答。仅改百分比展示时复用原口径并说明换算。绑定结果列前核实存储单位。

## 正式维护哪些指标

- 先找决定算法的业务依据。仅提出关注某比率，不能默认以全部记录为分母，也不为这个假设新建分子或分母。已有独立业务定义的部分照常维护。
- 目标应有独立、可复用的业务含义。区分固定筛选与当次切片、分组或枚举值统计，临时组合留给查询。
- 复用适用且可靠的已发布定义，只为新增或存疑的部分补证。已有分子和分母不自动确立两者的比率。受质疑的定义要用独立依据核实。
- 在授权内只补准确表达目标所缺的必要依赖，例如派生指标的父级、比率的分子和分母。目标定义已能确定其算法时，无需另证独立用途。

补证时采用用户或文档的明确定义、有明确业务上下文的获准 SQL 脚本或片段，或用户对生成 SQL 的明确确认或纠正。反馈只支持所指部分。提问、点赞、助手的回答和试算成功都不能确立口径。确认后可重新判断维护价值，仍须有写入授权并走提案和审批流程。

粒度、去重或缺测处理对结果有实质影响且未决时，说明缺口和影响，不预检或提交相关项。

## 核对现状与计算

盘点指标用 list_knowledge 传 kind=metric。核对已有口径用 get_knowledge 在 id 或 ids 填指标正式名称或 ID，直接传 expand=references、recursive=true 和 view=full，按 via.from 和 path 检查父指标、公式、原子输入、窗口和筛选。反查使用处选 expand=referenced_by。只看关联用默认摘要，默认一层。truncated 为真时同条件传 next_cursor 给 cursor，失效从首页重查。核对 unresolved，too_large 改用 id 单读，缺失、错误或待结算时不能确认完整口径。

1. 维护先查 list_knowledge_changes（status=open，含联合包与依赖），用 get_knowledge_change 核实相关 ID，等价待审报原记录。复用已展开的定义，核对来源、绑定和公式直到原子。需要定位才用 search_knowledge 查业务名、别名、来源资产、字段或规则。缺失或错误无新线索不重查。
2. 原始读数、金额是 Field。只有已证实的计算结果列才绑定 metric_id。逐个输入核对来源表、粒度、统计对象、去重键、单位、时间字段、窗口和筛选与聚合的顺序。合并前核对范围是否重叠，明确缺值对计算的影响，不默认补零或把相加当去重。有库时按需合查键重复、各输入非空数和实际筛选值。列名、少量样本或文本键不同都不能证明业务规则。
3. 例如同一设备一天多条读数，count_rows 统计行，count_distinct 按已确认的设备逻辑键去重。按文本去重只说明键数。复用字段或指标不证明结果表的加工来源，无直接依据省略 upstream。按业务实体筛选还需确认多行状态不一致时的归属。
4. 正式维护时，特殊取值影响筛选就按适用规则核实分子、分母的纳入范围。直接比较不可靠时，查找有依据的等价条件，例如明确规定的状态集合。有数据时按 semantic-source-profiling 检查误选和漏选，只有资料时注明未实查。无法准确表达就说明缺口，不擅自更换分母。

## 选择一种指标结构

引用已发布字段和指标优先用正式名称，也可用 ID。field_id、metric_id、parent_metric_ids、partition_by、order_by.field_id 和 editing_id 都遵循此规则。别名只作检索线索。

用 get_knowledge_schema 读取 metric 概要，按需传 path 查 /calculation、/where 或 /formula 的嵌套约束。用 description 交代已确认的业务范围与单位，不增造顶层键。若同表多个角色共用一个 field_id，核实计算或筛选能否选中所需角色。列备注不能指定公式输入，无法区分时说明缺口，暂停相关指标。

- atomic 用 calculation，无 where、父级或公式。aggregate 和 window 的参数只用 field_id。窗口核实分区、排序和方向。
  - row 的 operands 可用逻辑字段、嵌套行级表达式和十进制字符串常量。四则运算按顺序传两个参数，函数为 add、subtract、multiply、divide。abs 只传一个参数。
  - 例如明确要求逐行把米换成千米时，expression 用 `{"function_id":"divide","operands":[{"field_id":"distance_m"},{"kind":"number","value":"+1000"}]}`。
- derived 以 parent_metric_ids 引用同一原子根的原子或派生指标。单父必须有本层 where，多父合并继承条件。筛选用逻辑字段，核对 AND、OR、类型和字面量。例如等值条件 {"field_id":"account_status","operator":"=","value":{"type":"text","literal":"active"}}，IN 用同类型 literals。无 calculation 或 formula。
  - literal 和 literals 各成员都传字符串。数值零用 `{"type":"number","literal":"0"}`，文本空串用 `{"type":"text","literal":""}`。IN 的文本列表也可含 ""。判断 NULL 用 IS NULL 或 IS NOT NULL，省略 value。
  - 仅在来源能区分且口径明确时才比较空串。在 SQLite 中，`列 <> ''` 同时排除空串与 NULL，`列 < ''` 表示小于空串。先核实 NULL 是否应保留。提交前用候选的实际运算符、值和继承条件核对应选与应排除的记录。用已有证据，必要时合查。同一列混合多种含义时，非空未必足以选中目标。
  - 类型报错按路径检查实际传值，完整传入 draft 或 metric。空对象 {}、漏填、空白字符都不能代替空串。有依据才纠正一次，仍失败就报告参数传递问题并停止该项，不换值、字段或 NULL 判断，不据此认定契约不支持。
- composite 用 formula 表达式树，无顶层筛选。binary 按运算顺序填写 operator、left、right。至少直接引用两个不同的 metric_id。常量用十进制字符串，正数可带正号，例如 `{"kind":"number","value":"+100"}`。
  - 比率核实分子和分母的范围、粒度、单位与零分母处理。只要求百分比展示时保留原比率，在描述中说明展示换算。业务定义明确要求改变计算尺度时才把换算写入公式。

行级或复合常量预检提示收到 number 时，保留完整候选，按错误路径只纠正 value 的写法。仍失败就报告，不另造公式试探。

## 派生查重与提交

- 联合建档按 semantic-asset-maintenance 整包预检。新成员用正式 ID 或包内唯一的 @短名，计算、父指标、筛选、窗口和公式中沿用对应标识。已发布依赖核对 bindings 中的名称与正式 ID，提交用整包 candidate_ref。
- 仅来源已发布、可解析的派生草稿调用 match_metric。draft 只含 parent_metric_ids 和可选 where，编辑另传顶层 editing_id 排除自身与下游。条件或来源改变后重查。原子与复合用定义和依赖逐项比较。
- ready 时核对 effective 与 identical，同字段同类型 IN 按集合比较，换序不能另建。业务一致复用已发布指标。parents 仅表示可证明的上级，逐项核对 inherited 和 binding 中剩余条件。只有安全绑定、有效范围等价且用户确认才调整父级。无 binding、无命中或 unresolved 不推定等价或不等价，不强行改写。
- 沿每条引用检查缺失、自引和间接循环。待审依赖不能用于独立提交。只在维护范围内有依据且有实质差异时按 semantic-proposal-tools 办理。独立创建预检用 operation=create，metric 包含 name、type 和对应结构。更新用 read_ref 和不含身份字段的顶层 proposal，切换类型时清理互斥项。

aliases、parent_metric_ids、conditions、literals、operands、evidence 即使只有一项也用数组，不能包成 item 对象。

说明可复核口径、依赖、证据与未知。仅解释或无差异时只读结束。
