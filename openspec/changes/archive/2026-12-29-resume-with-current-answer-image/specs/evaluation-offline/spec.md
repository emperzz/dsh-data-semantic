## MODIFIED Requirements

### Requirement: Freeze batch inputs in the shared snapshot store

工作台 SHALL 按非空、唯一且有序的有效题号清单创建固定批次。批次 SHALL 保存所选题的操作者元数据、登记模型配对以及该数据集完整候选库快照的可校验绑定。工作台新计划 MUST 可在没有执行、策略指令、答题镜像及逐题尝试时发布。执行计划 SHALL 绑定解析后的模型调用控制、指令原文与版本及评分版本，记录创建时的答题镜像标识。批次计划 SHALL 含候选库的数据库映射和文件指纹，并引用宿主发布的不可变共享版本。答题、SQL 验证、评分、续跑和 Agent 复核 MUST 使用批次绑定的同一快照版本。续跑 SHALL 核对当前运行契约，逐题记录实际评分版本。每次答题 MUST 复用既有受限单题契约，启动独立 DSH 会话。批次凭据和报告文件 MUST 留在答题环境之外。

#### Scenario: Plan a fixed selection across databases

- **WHEN** 操作者以两个不同目标库的有效题号创建批次
- **THEN** 计划保留提交顺序和每一道题的目标库，两题共用一份可校验的完整候选库快照，纯计划不得单独答题

#### Scenario: Reject an invalid or changed batch input

- **WHEN** 题号清单为空、重复或超出题集，或者续跑发现快照签名或运行契约不一致
- **THEN** 操作失败且不请求模型

#### Scenario: Require a frozen parent and shared snapshot

- **WHEN** 读取无冻结父批次的独立原执行、自带快照的批次或来源不完整的记录
- **THEN** 拒绝将其用作当前批次或策略执行，不生成替代来源或改写文件

#### Scenario: Reject a missing or modified shared snapshot

- **WHEN** 绑定的共享版本缺失、被篡改，或者其引用越出受信存储边界
- **THEN** 运行和复核拒绝使用该引用，保留先前已发布的批次结果

### Requirement: Bind one answer execution per strategy to a frozen batch

评测器 SHALL 在同一批次上使用相同的有序题号、冻结题干、私有评分输入及可校验的全体候选库快照创建独立执行。每次执行 MUST 绑定所属批次、执行标识、策略、模型与调用控制、提示词和评分版本。创建时的镜像身份仅作记录，续答 MUST 使用当前策略镜像，不得因历史标签或 ID 变化拒绝答题。每题尝试、预测、判分、复核与回放 MUST 可定位到所属执行。A 使用已有四个答题工具。执行 MUST NOT 绑定或恢复历史说明和知识版本。

#### Scenario: Create independent executions in either order

- **WHEN** 冻结批次上任一策略已有预测和正式评分，所有者选择另一策略
- **THEN** 两次题号、顺序、题干、候选映射和快照一致，新执行从未答开始并生成独立尝试
- **AND** 已有执行的产物和复核来源可核查，同批不能重复创建已发布的策略执行

#### Scenario: Resume the selected execution at its own publication boundary

- **WHEN** 所选策略的首题预测已发布、正式评分未发布时进程中断，随后显式继续
- **THEN** 只补该执行的判分，跳过该执行已完成题，其他执行的尝试和得分不参与恢复
- **AND** 绑定快照或运行契约不可验证时显示具体诊断，暂停新的模型调用
