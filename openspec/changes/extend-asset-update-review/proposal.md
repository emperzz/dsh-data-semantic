## Why

只读差异能发现改动，但当前普通更新必须完全匹配提交基线，审批也无法查看服务端预检、编辑后批准或撤回并替换。

## What Changes

- 新增明确区分的定向列提案、锁内合并及可定位冲突。
- 提供候选预检、编辑后批准并保留原提案，定义撤回、替代、同请求重试。
- 工作台展示实时基线或列冲突，并由服务端结果驱动审阅动作。

## Capabilities

### New Capabilities

- `extended-asset-update-review` 规定定向列更新与扩展审批。

### Modified Capabilities

- `asset-update-review` 明确普通完整基线审批规则及定向列审批的分流。

## Impact

资产更新契约、审阅和恢复领域流程、认证接口、资产审阅交互。
