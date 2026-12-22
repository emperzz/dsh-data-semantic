## Why

需要在第二个 SQLite 题集上衡量已发布知识相对基础查库和直接使用说明的同题收益，同时隔离正式知识和各数据集的私有评测内容。

## What Changes

- 接入现有受管 KaggleDBQA 完整题集、候选库和原生说明，保留官方划分作为来源信息。
- 通过同一启动器、维护和审批入口、批次、抽样、策略计划、受限容器、执行评分、恢复及配对报告完成评测。

## Capabilities

### Modified Capabilities
- evaluation-environment
- bird-offline-evaluation
- bird-web-evaluation

## Impact

现有 BIRD Dev 输入与三策略不变。需要更新本机答题镜像以核验八库，保留旧安装清单。其他执行引擎及付费整轮运行不在范围内。
