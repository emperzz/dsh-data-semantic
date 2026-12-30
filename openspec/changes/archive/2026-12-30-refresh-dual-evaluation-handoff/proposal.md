## Why

接手机需要继续维护暂停中的 BIRD Goal 并查阅两套评测结果。原交接快照只覆盖空 BIRD 和早期 KaggleDBQA，缺少本机独有的维护与评测历史。

## What Changes

- 用当前两个独立实例的快照替换旧包，允许在新检出中分别恢复。
- 沿用受管资源校验、路径重绑定与最后登记，保留暂停状态，隔离凭据和审批开关。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `evaluation-handoff` 支持两套非空环境及暂停目标的恢复。

## Impact

仅影响 handoff 数据、恢复程序和跨主机说明。运行中宿主、原始实例、业务逻辑和评测口径保持原状。
