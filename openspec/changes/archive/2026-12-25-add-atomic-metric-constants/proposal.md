## Why

逐行把米换成千米、把不含税金额乘以固定系数，都需要在字段旁写入数值。原子指标目前只能引用字段或嵌套表达式，这类已确认的口径无法直接维护。

## What Changes

- 为原子指标行级函数增加数值常量操作数，沿用复合公式的十进制字符串表示，保留数值原文和参数顺序。
- 在工作台录入、修改和展示含常量的表达式，助手可按同一契约预检和提交。
- 保留现有字段与表达式写法、聚合和窗口函数的参数限制，以及复合公式至少引用两个不同指标的规则。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `knowledge-contract-validation` 支持行级常量并校验类型、数值和引用。
- `knowledge-object-workflows` 支持行级常量的编辑、预览和保存回读。
- `assistant-knowledge-discovery` 说明工具参数、预检纠错和受管提案行为。
- `managed-assistant-skills` 指导助手按已确认口径填写行级常量。

## Impact

涉及指标 Schema、领域模型、工作台指标表单和目录、助手提案参数和默认指标技能。新增节点只由更新后的读写端识别，既有文档无需迁移。无新依赖，不改变审批流程。
