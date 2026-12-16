## Why

手写标识和重复组装候选会使合法定义在提交时失效。上轮验收中，单元素别名变形后重写的指标丢失了原有证据。

## What Changes

- 单项新指标和独立批次预检可由宿主分配缺省 ID，成功回执返回可复用标识。
- 对齐单项和独立批次的创建参数，明确提交理由和证据。仅在声明为别名列表的文档属性上兼容单个文本的明确包装。
- 保留目录实时校验、批次逐项结果、原键重放及依赖约束，不引入候选缓存和错误计数器。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 补齐可由系统确定的创建参数。
- `managed-assistant-skills` 更新指标建模及提案流程。
- `batch-proposals-and-auto-review` 保持批次的稳定标识和逐项校验。

## Impact

配合删除知识契约版本的变更。涉及 Semantic 工具声明、默认技能、定向测试及合成宿主验证。既有实例覆盖保持不变。
