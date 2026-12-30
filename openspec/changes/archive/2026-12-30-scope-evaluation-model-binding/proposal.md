## Why

BIRD 已用 Flash 完成 197 道题。为同一供应商新增 M4 后，整份模型目录的指纹变化阻止了原执行续跑，实际答题参数未变。

## What Changes

- 仅绑定 DSH 当前评测模型与供应商的调用设置，保留已冻结记录与逐次派发校验。
- 预检区分当前不匹配项和已解除的历史阻塞。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `evaluation-web` 调整同一评测模型的配置等价条件。

## Impact

涉及宿主评测模型解析、工作台预检和回归测试。无需改写评测题单、结果或实例设置。
