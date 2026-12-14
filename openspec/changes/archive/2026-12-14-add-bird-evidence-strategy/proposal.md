## Why

BIRD 的逐题 evidence 会指出当前问题的编码、字段或计算口径。保留现有 A、B 的答题边界，在同一题单补测 C，才能观察这些提示对自主选库和 SQL 结果的影响。

## What Changes

- 新增 C，沿用 B 的可查原生说明，首条用户消息附当前题非空 evidence。保留 11 库自主选库、冻结输入、评分和已有执行。
- 在单批及整轮显式选择并执行 C，独立续跑、回放和重评。
- 支持 B 相对 A、C 相对 A、C 相对 B 的同题对照，按题目有无提示分组，在授权详情核对 C 对应的题目提示。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bird-offline-evaluation` 调整受限单题会话的逐策略输入和校验。
- `bird-web-evaluation` 扩展可运行策略、切换对照、逐题核查与分组。

## Impact

涉及 semantic-eval 的策略与输入构造、semantic-plugin 的执行和报告、semantic-fullpage 的对照界面、相邻测试与 README。现行控制库通过既有策略扩展流程接纳 C。无新增依赖、外部模型服务或数据源。
