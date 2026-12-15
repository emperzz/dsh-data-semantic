## Why

单表维护需要用户自己拼接探查、依赖提交和核验步骤，合法的待结算记录还会阻断回查。

## What Changes

- 为通用 Semantic 增加单表维护技能，分离资产分流与提交回查。
- 按 ID 读取未结算变更并保留诊断。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- managed-assistant-skills：单表维护与默认技能生命周期。
- assistant-knowledge-discovery：未结算详情只读可见。

## Impact

影响受管技能、领域读查询与宿主验收。沿用既有审批、写入协议和 DSH 版本。
