## Why

第三阶段需要一个可复测的同会话自主建设基线。Semantic 已有查证和受管提交能力，但未接入 DSH 的 Goal 命令和模型工具，长期任务在一次答复后需要用户推动。

## What Changes

- 允许用户在 Semantic 使用原生目标栏和 `/goal`，允许模型从明确的长期、多对象建设请求创建目标，在同一会话继续。
- 指引助手按最新范围查证进展，区分完成、仍可推进和需要澄清，保留普通问答与简单维护的路径。
- 在隔离实例验证自动续轮、控制与恢复、跨轮授权失效，记录固定响应与真实模型各自能证明的行为。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `semantic-workbench` 增加 Semantic 预设的原生目标与续轮行为。

## Impact

涉及全页 bundle 的预设声明、固定身份和相邻回归。沿用锁版 DSH、Standard、19 个项目工具以及现行来源和知识写入边界。全库建设技能和综合优化留给后续批次。
