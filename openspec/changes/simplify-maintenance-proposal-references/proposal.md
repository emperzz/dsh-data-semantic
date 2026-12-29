## Why

维护助手读过完整定义后仍须复写目标、原值和操作，长正文与嵌套名称容易抄错。单项预检不能并入独立批次，批量预检又强制重抄原键，增加了重复参数和错配机会。

## What Changes

- 完整读取签发本执行会话 read_ref，直接更新与可选预检复用原始身份和原值，受理仍核对当前目录。
- **BREAKING** 单项与批量成功预检的独立候选可跨两种提交形态复用，省去重复操作、目标与条目键。整包继续单独提交。
- 调整工具声明、授权、回执与默认指引。在独立目录对照整合基线，不迁移历史回执。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 支持完整读取引用及引用更新预检。
- `batch-proposals-and-auto-review` 统一候选与读取引用的受理、证据、授权和重放。
- `managed-assistant-skills` 调整主助手和建设助手的参数与冲突处理指引。

## Impact

涉及目录查询与提案绑定、DSH 工具与事件、建设范围、默认技能和测试。沿用现有审批与查询证据，不改 SQLite、知识文档格式或失败草稿流程。
