## ADDED Requirements

### Requirement: 独立指标 Agent 变更的专用写入

仓储 SHALL 对独立指标 Agent 记录启用专用提案与审阅入口。

#### Scenario: 通用入口尝试创建或覆盖工作流记录

- **WHEN** 通用创建或替换试图写入独立指标 Agent 记录，或以其他类型的记录覆盖已有指标 Agent 记录
- **THEN** 调用报告应使用专用入口，目标文件原样保留
