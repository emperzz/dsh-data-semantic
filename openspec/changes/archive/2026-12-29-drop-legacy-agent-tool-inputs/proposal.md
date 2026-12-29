## Why

保守精简已经统一了资产工具。继续接收旧联合预检参数和统计旧资产提交名称会保留两套判断，现已确认只支持当前版本。

## What Changes

- **BREAKING** 联合预检需要同时声明 kind=asset、operation=create，历史无标记的预检引用不能再用于提交。
- 会话汇总只识别现行单项和批量工具的提交事件。保留当前工具的跨轮统计和独立回查。

## Capabilities

### Modified Capabilities

- assistant-knowledge-discovery
- semantic-workbench

## Impact

适用于当前 Semantic 工具、会话摘要与相邻测试。保留 19 个项目工具。不迁移数据，不改发布、审批、写入重放或当前变更历史的读取方式。
