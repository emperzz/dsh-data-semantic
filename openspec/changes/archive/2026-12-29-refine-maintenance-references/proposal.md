## Why

BIRD 维护中多次把读取引用和显式更新参数混传，独立批次也曾整批混用候选参数。两个宽表联合预检因资产未引用指标失败，纠正时重发了 103 份未变字段。

## What Changes

- **BREAKING** 统一引用形态，拒绝重复目标与操作，按项指出具体多余键。读取恢复严格原值。
- 失败联合包可按原成员标识移除、完整替换，或更改资产顶层属性，再执行整包预检。
- 改善未用成员诊断和默认指引。对照实施前真实工具链验证结果和开销。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 预检形态和联合包纠正。
- `batch-proposals-and-auto-review` 引用提交的互斥和诊断。
- `managed-assistant-skills` 更新与纠错路径。

## Impact

维护插件、建设授权、默认指引和测试。不迁移历史输入、回执或实例，不改审批、存储格式或引用长度。
