## ADDED Requirements

### Requirement: 展示别名更新和原值的正确格式

知识工具 SHALL 在支持别名的更新预检和提交参数中，向模型展示 `proposal.aliases` 和 `before.aliases` 为字符串数组或 JSON null。沿用既有知识契约和更新校验，保持逐项诊断。

#### Scenario: 首次补充业务别名

- **WHEN** 助手为字段、领域卡或指标首次补充业务名和缩写，使用单项或批量更新
- **THEN** 模型可见的声明支持提交完整字符串数组，原值缺省用 JSON null，移除别名仍可提交 null。单独的资产更新不声明别名

#### Scenario: 原值缺失或别名错层

- **WHEN** 更新遗漏对应原值，或把别名数组包进 item 对象
- **THEN** 不猜测原值、不解包更新，不受理错误补丁，不改动已有定义
