## Why

对象已有的引用关系和历史会约束删除或更改资产身份。人工需要在实际操作前看到阻断原因，并在成功后追溯。

## What Changes

- 在工作台预览引用和待处理记录，提供经认证的删除与资产改名。
- 在写锁内重新核对引用和目标身份，持久化意图、完整快照并恢复中断。
- 使历史可按有效重命名链查询，保留现行删除和 ID-only 历史读规则。

## Capabilities

### New Capabilities

- `reference-safe-delete-and-rename` 规定引用保护、人工删除与资产改名。

### Modified Capabilities

无。

## Impact

引用查询、领域删除及移动、快照和审计、工作台确认与恢复页。
