## MODIFIED Requirements

### Requirement: Fixed BIRD batch plan

操作者 SHALL 以非空、唯一且有序的有效题号清单创建批次。批次 SHALL 保存所选题的操作者元数据、模型与接口、指令原文及版本、答题镜像标识、评分版本，以及完整 11 库快照的可校验绑定。绑定 SHALL 包含快照位置的受支持表示、数据库映射和文件指纹，允许批次自带快照或引用宿主发布的不可变共享版本。答题、SQL 验证、评分、续跑和离线重评 MUST 使用批次绑定的同一版本。每次答题 MUST 复用既有受限单题契约，启动独立 DSH 会话。批次凭据和报告文件 MUST 留在答题环境之外。

#### Scenario: Plan a fixed selection across databases

- **WHEN** 操作者以两个不同目标库的有效题号创建批次
- **THEN** 计划保留提交顺序和每一道题的目标库，两题共用一份可校验的 11 库快照

#### Scenario: Reject an invalid or changed batch input

- **WHEN** 题号清单为空、重复或超出题集，或者续跑发现快照签名或运行契约不一致
- **THEN** 操作失败且不请求模型

#### Scenario: Consume both supported batch layouts

- **WHEN** 当前评测工具打开自带 11 库快照的历史批次，或打开使用共享快照的新批次
- **THEN** 能读取报告，并用该计划绑定的数据库映射和文件指纹核验续跑和重评
- **AND** 已发布的批次和结果保留其既有布局和记录

#### Scenario: Reject a missing or modified shared snapshot

- **WHEN** 绑定的共享版本缺失、被篡改，或者其引用越出受信存储边界
- **THEN** 运行和重评拒绝使用该引用，保留先前已发布的批次结果
