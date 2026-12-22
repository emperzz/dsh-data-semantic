## Why

Windows 评测弹出终端。已验证的预测在正式评分中重复执行，对扫描大量行后仅返回少数结果的题耗时明显。

## What Changes

隐藏 SQLite 后台窗口，复用同题完整验证的小结果，并用暂停的 KaggleDBQA A 策略预测进行对照回放。

## Capabilities

### Modified Capabilities

- bird-offline-evaluation
- sqlite-data-source

## Impact

涉及 SQLite worker、比较器与逐题评分。持久化格式与独立重评沿用已有契约。
