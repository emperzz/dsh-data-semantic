## ADDED Requirements

### Requirement: 助手按读取原值提交普通补丁

主会话及建设助手的指引 SHALL 说明直接更新和按需预检使用相同的原值约束。

#### Scenario: 补丁原值冲突

- **WHEN** 已有完整定义或提交遇到原值冲突
- **THEN** 提示按改动维度填写 before，缺省用 JSON null。冲突时重读重算并保留并发内容，不恢复固定预检，不以猜测原值重试。定向列继续使用逐项 before
