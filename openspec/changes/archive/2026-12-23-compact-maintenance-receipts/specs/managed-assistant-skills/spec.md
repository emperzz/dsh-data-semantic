## ADDED Requirements

### Requirement: 按交接需要索取候选

默认提案技能 SHALL 对需要正式 ID 或规范化结果的创建、联合建档保留完整候选。常规更新只提交变更维度或适用的列补丁，保留理由、证据与原值。

#### Scenario: 已核实的局部更新

- **WHEN** 预检局部更新且输入足以核对改动，随后提交返回匹配的 verification.verified=true
- **THEN** 可省略完整候选回显，沿用最小补丁与查询引用，无需重复读取。续轮、未决或异常按 ID 批量核实，按需读详情
