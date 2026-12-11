## ADDED Requirements

### Requirement: Bind independent answer executions to a frozen batch

评测器 SHALL 在同一批次上使用相同的有序题号、冻结题干、私有评分输入及可校验的全体候选库快照创建独立执行。每次执行 MUST 绑定所属批次、执行标识、策略、可用资料版本、模型与调用控制、提示词及镜像身份、评分版本。每题尝试、预测、判分、重评与回放 MUST 可定位到所属执行。A 使用已有四个答题工具，资料版本为空。

#### Scenario: Run A twice without inheriting answers

- **WHEN** 原 A 已有预测和正式评分，所有者新增一次 A
- **THEN** 两次题号、顺序、题干、候选映射和快照一致，新执行从未答开始并生成独立尝试
- **AND** 原执行已发布产物和重评来源可核查

#### Scenario: Resume the selected execution at its own publication boundary

- **WHEN** 第二次执行第一个预测已发布、正式评分未发布时进程中断，随后显式继续
- **THEN** 只补该执行的判分，跳过该执行已完成题，其他执行的尝试和得分不参与恢复
- **AND** 绑定快照或运行契约不可验证时显示具体诊断，暂停新的模型调用

#### Scenario: Identify historical inputs without rewriting them

- **WHEN** 浏览自带快照的旧批次、共享快照的管理批次或部分来源信息缺失的历史记录
- **THEN** 原有可读报告与离线入口保留，已核实的历史 A 可用于对比，未知契约标为未知，无法验证输入的记录不启动新执行
- **AND** 外部登记批次的新增执行产物写入受管理位置，历史文件保持原位
