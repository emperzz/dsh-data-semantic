## ADDED Requirements

### Requirement: Retry timed-out Docker snapshot preflight checks

答题器 SHALL 在快照准备阶段对 `docker info` 与 `docker version` 分别使用 8 秒命令时限，仅在命令超时时短暂等待并重试该命令一次。操作者取消时 MUST 停止等待和重试。

#### Scenario: A transient timeout clears

- **WHEN** 一个只读检查首次超时并在第二次成功
- **THEN** 当前题继续原答题尝试，重试不会重复启动答题会话或调用模型

#### Scenario: A check persistently times out or fails

- **WHEN** 一个检查连续两次超时或以其他执行错误结束
- **THEN** 当前题记录检查步骤、尝试次数、耗时、超时状态与可用退出信息，工作台提示失败步骤并允许继续批次
- **AND** 普通退出错误、daemon 身份不匹配、版本不兼容和快照完整性错误均不触发自动重试

#### Scenario: The host cancels during preflight

- **WHEN** 宿主在检查中或重试等待期间取消当前请求
- **THEN** 答题器终止检查，且不会启动下一次检查或模型调用
