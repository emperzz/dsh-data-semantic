## Why

变更中的查询定位和助手解释不足以独立复核查询条件及实际数据。原会话丢失后尤其难以发现抄录或推断错误。

## What Changes

- **BREAKING** 工作台受理时保存核验过的查询参数和可见结果，替换查询定位及简单 COUNT 摘录。旧格式不兼容，不迁移。
- 在变更详情和审阅界面展示证据，保留原提交参数、权限、截断和重放语义。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `knowledge-contract-validation` 定义查询证据结构。
- `sqlite-data-source` 保留工作台回执的原始表示。
- `batch-proposals-and-auto-review` 核验并绑定各项证据。
- `assistant-knowledge-discovery` 可直接读取历史查询。
- `managed-assistant-skills` 更新引用和复核指引。

## Impact

影响变更 YAML、宿主提案工具、助手指引和审阅页面。查询数据将随变更留存和共享，评测答题协议不变。
