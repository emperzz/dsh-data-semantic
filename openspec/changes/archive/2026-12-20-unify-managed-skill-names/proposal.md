## Why

同一目录中存在裸调用名和双前缀，用户和助手难以从技能 ID 判断实际命令。

## What Changes

- **BREAKING** 统一受管技能的业务 ID 和原生调用名，移除旧名称和兼容分支，不迁移实例文件。
- 更新技能引用、工作台提示、文档和回归用例。

## Capabilities

### Modified Capabilities

- `managed-assistant-skills` 统一命名和引用。

## Impact

涉及插件技能注册、默认 Markdown、技能编辑和 DSH 原生调用。已有实例文件按新 ID 规则识别。
