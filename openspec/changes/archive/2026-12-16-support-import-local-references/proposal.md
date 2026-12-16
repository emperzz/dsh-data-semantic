## Why

上一轮[对照实验](../2026-12-16-evaluate-import-local-references/verification.md)中，临时引用减少了首次整包通过所需的预检调用。用户已确认采用修订后的 C 版，保留原有正式 ID 写法。本次将该输入能力纳入产品及现行规格。

## What Changes

- validate_knowledge_candidate 的联合包支持新字段、指标用包内 @ 短名。返回可提交的正式候选，并在有需要时标明诊断和警告关联的局部标识。
- 保留正式 ID 和混用写法。默认技能与工具速查说明正式提交、纠错和重试边界。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 增加联合预检的包内引用。
- `managed-assistant-skills` 指导助手区分临时标识和正式候选。

## Impact

改动限插件输入、回执、指引和回归。工具数量、持久化格式、领域校验、审批和恢复入口不变。
