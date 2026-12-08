## ADDED Requirements

### Requirement: 物理列名可包含半角百分号和斜杠

资产 4.1 的共享列名约束 SHALL 接受半角百分号 `%` 和斜杠 `/`。

#### Scenario: 保留 BIRD 数据源的物理列名

- **WHEN** 使用 `Charter School (Y/N)` 或 `Percent (%) Eligible Free (K-12)` 等原名登记资产列，声明粒度或分区键，并提交列级更新
- **THEN** 候选和目录校验通过，审批按原名更新目标列，保存后的名称和列引用与输入完全一致
