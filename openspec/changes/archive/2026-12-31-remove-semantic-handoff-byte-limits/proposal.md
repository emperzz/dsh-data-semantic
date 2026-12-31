## Why

维护任务的文件和更新目标需要逐项授权。一次合法委派中 115 个更新目标与 20 个文件就占用了约 5 KiB，迫使主助手重写交接内容才能启动。补充指令和完成通知也可能因长度丢失必要信息。

## What Changes

- 取消 Semantic 在创建子助手、补充指令和交回报告时设置的 8 KiB 限制，复核技能只指导简明表达。
- 保留授权、跨会话引用、异常终态与变更核实规则。

## Capabilities

### Modified Capabilities

- semantic-workbench

## Impact

影响 Semantic 委派工具、通知过滤、复核技能和浏览器验收。无需迁移实例或保留旧限制。
