## Why

[真实会话试验](../2026-12-18-refine-semantic-evidence-guidance/query-receipts.md)发现手写定位与实际查询不一致。自主建设需要在受理前确认查询确实成功、属于当前会话且仍有可用授权，减少重复转写统计。

## What Changes

- 工作台查询返回本次成功调用的引用。新提案的 query_log 使用该引用，宿主通过 DSH 事件查证，领域入口在受理前绑定。
- 复用现有证据定位保存有限事实和范围。**BREAKING** 查询证据缺少引用时契约校验失败。保留合规记录的原请求重放、批内失败隔离、人工与自动审批及恢复。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `sqlite-data-source` 提供工作台回执与可复核快照标记。
- `knowledge-contract-validation` 校验查询引用，正式受理时另核实回执。
- `batch-proposals-and-auto-review` 统一执行证据绑定，保留重放语义。
- `managed-assistant-skills` 说明引用、有限复用及结论边界。

## Impact

涉及工作台宿主、提案工具、领域、变更契约与助手指引。保持 BIRD 查询和页面预览契约。无长期结果库、额外模型或所有者策略调整。
