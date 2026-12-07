## Why

语义工作台用户需要在原生会话使用自己维护的业务指引，并能在工作台管理这些指引。迁移 Myceloom 的技能工作流和随仓库提供的四份业务指引，供当前的 DSH 会话使用。

## What Changes

- 增加「技能」列表和编辑页，支持创建、预览、编辑、启停及确认删除。
- 保留 YAML frontmatter 和 Markdown 存储格式，随包提供四份适配当前宿主与知识工具的技能。
- 接入 DSH 原生技能目录、用户斜杠调用与模型按需加载。

## Capabilities

### New Capabilities

- `managed-assistant-skills`：工作台管理技能及 DSH 原生调用。

### Modified Capabilities

无。

## Impact

语义插件的宿主服务、全页工作台、DSH 实例目录，以及相应的存储和真实浏览器验收。
