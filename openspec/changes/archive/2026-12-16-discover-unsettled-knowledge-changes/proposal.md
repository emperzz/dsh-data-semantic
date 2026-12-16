## Why

审批或人工操作中断后，新的 Semantic 会话通常只知道对象名。待审列表不含 applying，已落盘的对象又和完成发布的对象看起来一样，助手容易重复提案或误报完成。

## What Changes

- 扩展 list_pending_changes，默认仍查 pending，支持 applying、open、按成员定位和带总数的稳定分页。
- 让知识详情、检索、字段解析和派生指标匹配提示关联的待结算变更，保留按变更 ID 核对快照与诊断的入口。
- 更新内置技能，要求先查开放记录，再按对象实际落盘情况报告中断并提示所有者恢复。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 支持发现未结算的变更及其成员，修订发现工具的读取依赖和分页契约。
- `managed-assistant-skills` 明确跨会话维护开始时的开放变更核对与中断处置。
- `semantic-workbench` 同步 Semantic 固定身份中的维护前检查。

## Impact

影响 KnowledgeStore 只读查询、DSH 工具参数与回执、内置技能及相邻回归。无需迁移或额外索引。保持原有提案查重、文件权限、写锁、审批、结算与恢复策略。
