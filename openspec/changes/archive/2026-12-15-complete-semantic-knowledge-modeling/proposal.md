## Why

单表路径已经可用，独立指标、跨对象规则和文档证据仍缺少一致的按需指引。需要在同一个 Semantic 会话中说明何时可以复用或提交，以及哪些结论尚未核实。

## What Changes

- 补齐八项默认技能，新增指标建模，重写领域知识与来源库。沿用实例设置和原生调用名。
- 以合成材料、SQLite、真实宿主和隔离模型抽查验证知识维护、只读边界与回执。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `managed-assistant-skills` 增补指标、领域、来源的判断与交付条件。
- `semantic-workbench` 明确材料查找的授权范围，缺失时不跨实例代选同名文件。

## Impact

涉及插件内置 Markdown、默认列表、预检诊断、指标和联合建档参数声明与宿主回归。复用指标发现、知识提案、审批和 DSH 文件能力，保持契约、权限、模型管理和普通会话不变。
