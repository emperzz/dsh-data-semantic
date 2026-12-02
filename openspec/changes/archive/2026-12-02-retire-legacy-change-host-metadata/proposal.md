## Why

阶段 3B 已从 DSH 接收实际会话标识。通用写入仍接受三个仅由 Myceloom 旧宿主生产或消费的字段，使新目录可以形成无业务用途的依赖。

## What Changes

- 只读盘点可定位的本项目运行目录及合成夹具，记录部署证据边界和离线迁移条件。
- **BREAKING** 从变更 1.0 契约与类型中移除 `thread`、`tool_call_id`、`tool_item_index`。
- 保留可选的 `dsh_session_id` 与阶段 3A 未带会话标识记录的可读性。

## Capabilities

### New Capabilities

### Modified Capabilities

- `knowledge-contract-validation` 收窄变更记录可接受的宿主来源字段。

## Impact

变更 schema、类型、通用写入与目录校验、契约说明。已配置独立知识目录的部署按设计核查存量。
