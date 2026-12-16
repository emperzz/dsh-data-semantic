## Why

同一维护结果换请求键后仍可留下无变化的待审提案。重新分配 ID 还会让相同定义多次进入审批甚至发布，阻碍助手持续维护同一目录。

## What Changes

- **BREAKING** 同值更新和确定重复的创建在预检、受理前反馈错误，人工及自动批准时复核。保留已有请求、审计与结算恢复。
- 对创建的相近文本给出独立警告，引导助手回读并判断复用、更新或新建。
- 单项、批次和联合包复用同一判定，检查全部开放候选和已发布定义。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `batch-proposals-and-auto-review` 统一提案查重、复核与重试，修订同值更新的处理。
- `assistant-knowledge-discovery` 规定创建预检与提交回执中的疑似重复提示。

## Impact

涉及 semantic-core 候选、审批入口、批次回执、DSH 工具和默认技能。沿用现有知识及变更契约、写锁与策略，无须迁移已有目录。范围限于提案工作流，不新增待结算查询或分页。
