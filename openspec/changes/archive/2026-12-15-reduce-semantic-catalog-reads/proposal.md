## Why

同一批历史在一次助手提交中重复解析，在资产详情中还通过两次请求重复传输。即使只想读一个字段或确认询问对象仍在，等待时间也随无关历史增长。

## What Changes

- 助手正式提交在写锁内复用本项的目录读取，保留候选及提案各自的校验，审批与重试返回实际结果。
- 已发布对象按查询所需的目录和依赖读取，变更查询、完整校验和写入保留关联检查。
- 资产编辑详情一次返回当前定义、编辑标识和历史摘要，展开人工编辑时再读取快照。询问前的对象复核只取存在状态。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `batch-proposals-and-auto-review` 约束单项和批次提交的读取及回执。
- `assistant-knowledge-discovery` 明确查询范围和错误处理。
- `fullpage-asset-workflow` 合并详情与历史读取并按需展示快照。
- `assistant-object-context` 限定复核请求的开销和时机。

## Impact

涉及语义领域仓储、宿主资产编辑详情响应、对象查询和全页调用方。沿用现有存储格式与权限，不增加依赖，不调整 BIRD、历史兼容或无关接口。
