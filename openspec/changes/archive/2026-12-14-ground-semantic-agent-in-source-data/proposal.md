## Why
用户只问订单表粒度和字段复用时，助手需要辨认当前实例、核对实际数据和已有定义，避免从列名推断业务语义。

## What Changes
为 Semantic 加入实例与本轮引用摘要，提供两个只读分析技能和升级兼容测试。保留原生模式、模型与审批边界。

## Capabilities
### New Capabilities
无。

### Modified Capabilities
- `semantic-workbench` 增加轻量实例上下文。
- `managed-assistant-skills` 增加探查与字段判断方法及默认技能升级规则。

## Impact
全页预设、宿主、SQLite 发现结果缓存和受管技能。无新工具或写入流程。
