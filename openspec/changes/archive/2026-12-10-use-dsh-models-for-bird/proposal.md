## Why

BIRD 网页评测维护独立的模型登记和容器内固定输出上限，使评测参数偏离 DSH 模型设置，并将模型输出截断报告为宿主故障。

## What Changes

- 工作台通过 DSH 模型目录选择新批次的模型，通过 DSH 的模型服务执行请求。
- 把批次选择的模型、适配器调用参数以及答题镜像绑定在批次计划中。宿主直接运行容器和模型流，worker 按题接收最终证据。
- 移除旧的供应商直连答题入口、凭据解析和 SSE 检查；保留离线评分与报告工具。模型输出截断记录为模型故障。

## Capabilities

### Modified Capabilities

- `bird-web-evaluation`：复用 DSH 模型管理、调用和可复现的批次绑定。
- `bird-offline-evaluation`：保留评分与报告契约，用宿主 DSH 的受限会话产生工作台预测。

## Impact

评测设置、后台 worker、答题镜像、批次计划和工作台报告。
