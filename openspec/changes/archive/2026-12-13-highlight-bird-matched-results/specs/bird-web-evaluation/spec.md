## ADDED Requirements

### Requirement: Lead BIRD overviews with the matched conclusion

整轮与单批总览 SHALL 在独立成绩前标明所选范围、对照方向、配对口径、可比题数与总数、双方可比正确率及分子分母、改善、退化、净改善题数与百分点。独立正式成绩始终使用当前 EX。无可比题不得给出虚构的变化或成本。

#### Scenario: Explain gains under unequal coverage

- **WHEN** 八题按 3、4、1 冻结，A 正式正确 5/8，B 正式正确 2/4，当前可比 A 为 1/4、B 为 2/4，原版 A 为 0/4、B 为 2/4
- **THEN** 当前结论为 B 相对 A 净增 1 题和 25 个百分点，切换原版后净增 2 题和 50 个百分点，正式成绩不变。切换及分组不额外请求报告或详情

#### Scenario: Inspect a gap or return from evidence

- **WHEN** 只读到单侧或尚未运行，或从分组进入批次后返回
- **THEN** 显示可核实的成绩、缺口与适用入口。桌面和窄屏均可查看结论，保留适用的来源、筛选、口径、分组及展开目标

### Requirement: Explain average and incremental BIRD usage

工作台 SHALL 按策略逐项给出输入、输出 token、耗时、工具调用的含重试合计、每题平均和有效样本量。每净新增一道正确题的额外 token SHALL 使用全部可比题两侧输入与输出的合计差除以净改善题数，方向与对照一致。双方均正确的成本仍逐项取双侧完整样本。

#### Scenario: Include all matched outcomes and exclude gaps

- **WHEN** 可比题含单侧正确和双方都错，另有未配对题，全部可比题两侧输入、输出完整且净改善为正
- **THEN** 仅可比题进入总 token 差，包含其重试，负值表示节约，真实零值照常计入。改变口径或选组后重新计算

#### Scenario: Withhold an undefined incremental cost

- **WHEN** 缺少任一可比题的任一侧输入或输出、无可比题、净改善为零或为负
- **THEN** 不显示额外 token 数值，说明不适用或缺失原因。某项无有效样本时不展示零均值

### Requirement: Identify BIRD sources consistently across screens

运行、历史、结果、批次及重评 SHALL 对同一对象使用一致的短标识和可核对的题数、已有时间。重评作业和策略执行来源必须可区分，选择与操作依旧按完整标识绑定。

#### Scenario: Trace a round through run history and regrades

- **WHEN** 从运行历史核对某一轮的批次及策略，再看结果与重评
- **THEN** 同一轮短号一致，时间说明实际含义，不推断轮次序号。全量固定批次用父批次标识，重评标明实际策略和可用的执行来源

#### Scenario: Return from model controls without choosing another target

- **WHEN** 操作者在整轮使用原版 EX、B 原生说明查阅分组和仅 B 对分类展开一题，切到运行页再直接返回
- **THEN** 无论运行页没有批次还是记着别的批次，仍回到原轮、分组、口径和分类，只在重新核实题目归属后展开。浏览不发起控制请求
- **AND** 明确选择批次或执行、创建或进入计划后以新选择为准。已撤销的来源和失效授权不能恢复旧证据或回放
