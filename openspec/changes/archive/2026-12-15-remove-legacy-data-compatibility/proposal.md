## Why

开发期旧数据可舍弃。历史格式的猜测、升级和豁免让同一输入在不同阶段得到不同解释，尤其会影响题单绑定、自动审批和审计回查。

## What Changes

- **BREAKING** 只打开现行 BIRD 控制库或合法空库，拒绝旧模型登记及未指明策略的说明预检。
- **BREAKING** 停止继承旧页签、有限自动审批策略、无工作流标识的联合包和不符合当前审计规则的更新。
- 保留现行记录的可重开性、关联历史、冲突检查及中断恢复。删除迁移专用代码和测试，保留拒绝非法输入的回归。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bird-web-evaluation` 收窄控制库、模型登记和原生说明预检。
- `fullpage-asset-workflow` 按当前页签和选择恢复。
- `batch-proposals-and-auto-review` 仅接受全局策略。
- `asset-dependency-import` 联合包统一按工作流标识分流。
- `knowledge-contract-validation` 已结算提案和更新快照按当前规则验证。
- `knowledge-storage` 明确现行资产更新的写入和重开条件。
- `reference-safe-delete-and-rename` 只沿有效维护记录解析改名。

## Impact

涉及语义领域库、评测调度、宿主、全页工作台与合成测试。已有不兼容目录需保留原件并另选空目录。无自动清理、迁移、真实评测或依赖变动。
