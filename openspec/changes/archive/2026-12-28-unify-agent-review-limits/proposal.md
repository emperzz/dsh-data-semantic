## Why

KaggleDBQA 策略 B 的 #135 在 50.86 秒时请求第九条查证 SQL，触发次数上限而丢失本题进度。已完成的 299 份复核中有 101 份用尽额度。固定次数和分段超时会在整题仍有时间时阻断查证。

## What Changes

- 复核各轮准备、预览和追加查询共用单题时限，取消额外的次数和分段时限。
- 所有数据集复核采用相同的完整结果比较额度。

## Capabilities

### New Capabilities

### Modified Capabilities

- `evaluation-offline`：统一业务答案复核的执行限制。

## Impact

涉及复核 Worker、裁判、DSH 绑定、SQLite 读取及回放测试。普通答题、原始 EX 评分和工作台交互查询保持原有行为。
