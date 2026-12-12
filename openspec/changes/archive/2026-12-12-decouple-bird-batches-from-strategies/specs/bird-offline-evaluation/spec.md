## MODIFIED Requirements

### Requirement: Fixed BIRD batch plan

工作台 SHALL 按非空、唯一且有序的有效题号清单创建固定批次。批次 SHALL 保存所选题的操作者元数据、登记模型配对以及完整 11 库快照的可校验绑定。工作台新计划 MUST 可在没有执行、策略指令、答题镜像及逐题尝试时发布。执行计划 SHALL 绑定解析后的模型调用控制、指令原文与版本、答题镜像标识及评分版本。批次计划 SHALL 含候选库的数据库映射和文件指纹，并引用宿主发布的不可变共享版本。答题、SQL 验证、评分、续跑和离线重评 MUST 使用批次绑定的同一快照版本。历史批次续跑产生的新判分 SHALL 使用当前评分规则，逐题记录实际评分版本。每次答题 MUST 复用既有受限单题契约，启动独立 DSH 会话。批次凭据和报告文件 MUST 留在答题环境之外。

#### Scenario: Plan a fixed selection across databases

- **WHEN** 操作者以两个不同目标库的有效题号创建批次
- **THEN** 计划保留提交顺序和每一道题的目标库，两题共用一份可校验的 11 库快照，纯计划不得单独答题

#### Scenario: Reject an invalid or changed batch input

- **WHEN** 题号清单为空、重复或超出题集，或者续跑发现快照签名或运行契约不一致
- **THEN** 操作失败且不请求模型

#### Scenario: Consume both supported batch layouts

- **WHEN** 当前评测工具打开自带 11 库快照的历史批次，或打开使用共享快照的新批次
- **THEN** 能读取报告，并用该计划绑定的数据库映射和文件指纹核验离线重评
- **AND** 已发布的批次和结果保留其既有布局和记录

#### Scenario: Reject a missing or modified shared snapshot

- **WHEN** 绑定的共享版本缺失、被篡改，或者其引用越出受信存储边界
- **THEN** 运行和重评拒绝使用该引用，保留先前已发布的批次结果

### Requirement: Resume BIRD answers and published grades

每次执行 SHALL 串行处理所选题并记录每次尝试的起止、阶段、结果和故障原因。同一执行 MUST 只有一个写进程。存在已发布的预测时，恢复 SHALL 优先补评分且不得重调模型。已有完整评分的题目 SHALL 跳过且只统计一次。宿主或模型故障 SHALL 记录为基础设施失败。操作者 SHALL 能在题目边界停止并从同一执行恢复。

#### Scenario: Stop after one item and resume

- **WHEN** 第一题完成后退出，然后用同一批次继续
- **THEN** 第一题的预测、评分和尝试保持原样，第二题由新会话运行

#### Scenario: Recover across the prediction and score boundaries

- **WHEN** 进程在发布预测后、发布评分前退出
- **THEN** 续跑从保存的预测补评分
- **AND** 已完整生成但尚未公布的评分可直接公布且只出现一次

#### Scenario: Retry a model or host failure

- **WHEN** 某题在产生预测之前遇到模型或宿主故障
- **THEN** 记录一次有故障原因的尝试，后续续跑可以补做且故障不计为答错

### Requirement: Bind independent answer executions to a frozen batch

评测器 SHALL 在同一批次上使用相同的有序题号、冻结题干、私有评分输入及可校验的全体候选库快照创建独立执行。每次执行 MUST 绑定所属批次、执行标识、策略、可用资料版本、模型与调用控制、提示词及镜像身份、评分版本。每题尝试、预测、判分、重评与回放 MUST 可定位到所属执行。A 使用已有四个答题工具，资料版本为空。

#### Scenario: Run A twice without inheriting answers

- **WHEN** 读取旧版已经运行过两次 A 的同一批次
- **THEN** 两份历史执行仍各自保留原尝试、预测、判分与来源，不能相互继承

#### Scenario: Create independent executions in either order

- **WHEN** 冻结批次上任一策略已有预测和正式评分，所有者选择另一策略
- **THEN** 两次题号、顺序、题干、候选映射和快照一致，新执行从未答开始并生成独立尝试
- **AND** 已有执行的产物和重评来源可核查，历史同策略执行仍可原位读取

#### Scenario: Resume the selected execution at its own publication boundary

- **WHEN** 第二次执行第一个预测已发布、正式评分未发布时进程中断，随后显式继续
- **THEN** 只补该执行的判分，跳过该执行已完成题，其他执行的尝试和得分不参与恢复
- **AND** 绑定快照或运行契约不可验证时显示具体诊断，暂停新的模型调用

#### Scenario: Identify historical inputs without rewriting them

- **WHEN** 浏览自带快照的旧批次、共享快照的管理批次或部分来源信息缺失的历史记录
- **THEN** 原有可读报告与离线入口保留，已核实的历史 A 可用于对比，未知契约标为未知，无法验证输入的记录不启动新执行
- **AND** 外部登记批次的新增执行产物写入受管理位置，历史文件保持原位
