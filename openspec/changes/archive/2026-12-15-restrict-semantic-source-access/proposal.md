## Why

[第一阶段缺件验收](../2026-12-15-complete-semantic-knowledge-modeling/stage-one.md#失败修正与未验证项)中，Semantic 读到了另一实例的同名材料。缺件和损坏材料还触发了反复搜索。仅靠身份指引不能阻止原生工具执行越界请求。

## What Changes

- **BREAKING** 在 Semantic 预设内用 DSH 的工具策略拒绝未经授权的外部文件、目录切换和搜索。外部原件需要本轮明确指定及宿主逐次授权，保留原生上传和按需 Office。
- 限定附件和转换产物的文件、会话及轮次，不从文本、工具参数或历史继承授权。
- 固定身份和默认来源技能说明如何定位、纠正一次、停止和请求补件。依赖缺失证据或未决冲突的对象暂停，独立任务继续。
- 使用真实锁版宿主与本机合成端点做正反例，单独记录自主行为的复验目标。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `semantic-workbench` 收紧 Semantic 来源授权，其他预设保持原样。
- `managed-assistant-skills` 补全来源技能的失败停止指引。

## Impact

涉及全页 bundle、默认来源技能和宿主回归。保留 0.2.2-rc.5、现有知识与 SQLite 工具、实例覆盖及审批逻辑。排除第二阶段、提案去重、待结算、BIRD 和外部模型调用。
