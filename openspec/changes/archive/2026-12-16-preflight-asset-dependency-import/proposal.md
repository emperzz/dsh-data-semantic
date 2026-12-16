## Why

第二阶段批次 04 要让助手在提交前发现联合包中的引用和目标错误。当前会话预检拒绝 fields 和 metrics，独立条目无法验证未发布的依赖，审阅预览又要求已有待审记录。

## What Changes

- 扩展 validate_knowledge_candidate，接受与 submit_asset_import 相同的完整建档包，沿用正式受理的只读校验路径，按成员定位错误，区分冲突与相似提示。
- 保留普通单项、独立批次、受理后审阅及恢复语义。正式提案按实时目录重新核对。
- 修订默认技能、工具描述和速查。用合成任务核对自动分配及传递 ID 的效果。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 增加整包候选预检及诊断。
- `managed-assistant-skills` 单表建档按依赖分流并核验整包。

## Impact

涉及语义核心的联合建档受理、会话工具及默认技能、文档和测试。工具数、存储格式、审批入口和实例设置不变。范围限本批。
