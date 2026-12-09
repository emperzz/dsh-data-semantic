## Why

工作台每创建一个 BIRD 批次，就会复制完整的 11 个候选库。把同一题集拆成小批次时，相同的数据会反复占用磁盘和复制时间。

## What Changes

- 工作台管理批次按数据库内容版本共享宿主的一套只读 SQLite 快照。每个批次保存所选题及绑定的快照版本。
- 创建、答题、SQL 验证、评分、续跑和离线重评统一解析批次绑定的快照。候选库内容更新后可发布新版本，历史批次仍能解析其原版本。
- 继续读取已发布的自带快照批次及已登记的 CLI 批次。跨批次抽样在[后续变更](../../sample-bird-evaluation-by-round/proposal.md)中交付。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bird-offline-evaluation` 批次计划支持可校验的共享快照引用，并兼容自带快照的旧计划。
- `bird-web-evaluation` 工作台管理批次使用持久共享快照，页面沿用原有批次入口和授权边界。

## Impact

影响评测包的批次计划、快照发布、CLI 消费入口及 DSH 宿主的预检、执行、报告和重评。使用实例当前的评测运行目录作为共享快照的存储边界。
