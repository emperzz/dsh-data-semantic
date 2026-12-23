## Why

查证后逐项抄长查询引用容易出错，跨批续做还需要手工合并回执、回查和联合包。要让整轮维护可核实，并用一致的样例判断减少调用是否值得。

## What Changes

- **BREAKING** 工作台查询改用带校验位的数字短引用，原生结果保留完整核验信息。更新证据契约、工具和调用方，取消旧格式。
- 为 Semantic 主会话提供按本次会话实际受理与回查去重的只读汇总，涵盖受控 Builder，标识缺口和未决状态。
- 同输入比较按需列统计和合并 SQL，验证新版主会话直办与串行委派，评估一步创建及普通工具合并。保留独立复核、创建相似复核和联合包原子性。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `sqlite-data-source` 明确短引用及原生结果的对应关系。
- `knowledge-contract-validation` 限定查询证据格式。
- `batch-proposals-and-auto-review` 拒绝歧义、误抄和混用。
- `semantic-workbench` 提供执行会话的只读汇总。
- `managed-assistant-skills` 调整查证、续轮和交付指引。

## Impact

涉及 core 证据契约、插件宿主、Semantic 预设、受管技能和测试。仅在临时实例验证。评测答题协议、审批、幂等与恢复流程保持原状，无迁移或旧回执支持。
