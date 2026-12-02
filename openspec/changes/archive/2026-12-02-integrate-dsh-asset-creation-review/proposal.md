## Why

阶段 3A 已提供单资产创建的领域接口。阶段 3B 让用户在真实 DSH 会话中发起提案，并从语义工作台审阅和查询结果。

## What Changes

- 注册新资产创建提案工具，保存完整候选、理由、可用证据和宿主提供的会话 ID。
- 通过 DSH Connection 提供提案列表、详情及人工批准和拒绝，工具和工作台使用同一显式知识目录。
- 在原生主面板展示候选和审阅结果，保留侧栏入口及返回当前会话的操作。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `semantic-workbench` 增加 DSH 会话提案和工作台人工审阅。

## Impact

更新插件装配、知识目录配置及原生面板。语义领域层沿用阶段 3A，变更记录契约新增可选的 DSH 会话标识。阶段 4 继续覆盖批量、多对象和其他操作。
