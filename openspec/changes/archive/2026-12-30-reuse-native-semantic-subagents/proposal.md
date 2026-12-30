## Why

StudentMathScore 与 GeoNuclearData 的续批在同一主会话内重新加载技能并重建上下文。主助手需要自行选择直接办理、新建和续做，并能核实每次执行的实际变更。

## What Changes

- **BREAKING** 退役一次性建设、复核工具及旧回执格式，不恢复历史委派。沿用 DSH spawn、消息、子会话目录、恢复与结果通知。
- 保留建设与独立复核预设、串行建设、来源及写入权限、用户证据检查。允许主助手追加任务，授权按本次核实。
- 精简角色与受管技能指引，按实际提交核实跨轮结果，对照维护质量与输入成本。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `semantic-workbench`：受限新建、续做、独立复核与汇总。
- `managed-assistant-skills`：按需选用角色、会话及专业技能。
- `evaluation-environment`：评测维护允许同一套受限协作。

## Impact

影响 Semantic 预设、插件授权、会话汇总、默认技能和宿主验收。沿用当前 DSH 与知识契约，不修改实例数据。
