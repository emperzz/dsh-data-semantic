## Why

联合建档后的批量核对会把每项理由、审批元数据和整段查询证据交给宿主，挤掉后面的核对结论。建设和复核还可能把有据的取值解释当成完整值域，或只改描述留下矛盾。

## What Changes

- **BREAKING** 第 3 项调整 get_knowledge_change 的 verify 视图。优先展示变更状态、当前比对、后续修订与需展开的原因，完整审计保留在单读和工作台。
- 第 4、8、10 项合并调整固定提示、默认技能和工具说明。明确如何判断证据及复查修改，按需回显候选，区分只读复核与受限建设的 SQLite 交接。
- 第 9 项精简模型可见的批次参数声明，保持引用互斥、类型、必填和逐项诊断。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 调整批量核对与引用声明。
- `managed-assistant-skills` 明确证据充分性、修订一致性和按需调用。
- `semantic-workbench` 明确角色提示与独立复核的库定位。

## Impact

涉及 Semantic 工具、角色指引、默认技能与相邻测试。沿用已有审批和发布比对、原生委派、来源与权限检查。不做第 5、6、7 项，不改只读 read_ref 的签发、展示和使用，不改存储或既有实例，不为旧回执提供兼容分支。
