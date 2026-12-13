## ADDED Requirements

### Requirement: Resolve an explicit built-in BIRD execution contract

准备执行 MUST 以显式选定的内置策略解析指令版本、允许工具和资料要求，并将实际策略绑定到冻结题单和独立执行。不能仅凭资料是否存在推断策略。读取和续跑 SHALL 核对策略对应的资料与运行契约，保留现行 A 和 B 的提示词、隔离和模型输入边界。

#### Scenario: Reject an incompatible binding

- **WHEN** 准备执行时策略未知、缺失必需资料、基础工具策略携带说明版本，或续跑时指令与选定策略不符
- **THEN** 拒绝发布或请求答题，不回退其他策略。已保存预测仍按原有补评和独立重评规则处理

#### Scenario: Share inputs without sharing attempts

- **WHEN** 受限契约用于同一现行冻结题单上的不同内置策略
- **THEN** 各策略复用原顺序、题干、私有判分输入与共享快照，独立保存尝试、预测及评分。模型只接收该契约允许的指令、工具上下文和单题题干
