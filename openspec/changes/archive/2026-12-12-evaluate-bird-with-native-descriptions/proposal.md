## Why

同一题单上的 A 基线允许模型自主选库、查看 schema 和执行查询。用同一批题增加一次 B 执行，才能量出开放 BIRD 随库原生说明后，答案和每题成本分别发生了什么变化。

## What Changes

- 为已登记候选库的原生说明建立版本化只读资料，预检展示覆盖与解析诊断。
- 新增 B（可选读原生文档）策略、专用受限读取工具、执行级版本绑定和逐题查阅证据。
- 复用阶段一的执行对比，提供查阅率及双方均正确题目的配对成本。下一阶段的验收不以 B 胜过 A 为条件。

## Capabilities

### Modified Capabilities

- `bird-offline-evaluation`：A 与 B 分别声明可见资料、工具和答题契约。
- `bird-web-evaluation`：资料预检、执行选择和可核对的 A/B 结果。

## Impact

依赖阶段一 `compare-bird-batch-executions` 的执行身份和对比入口。涉及资料导入、镜像、宿主模型请求校验与工作台报告。范围限于随库 CSV。
