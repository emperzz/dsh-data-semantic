## Why

模型答题和容器启动期间，后续题即使互不依赖也只能等待。大批次的总时长接近各题用时之和。

## What Changes

- 评测设置增加环境级并行题数，适用于单批和整轮的策略执行。
- 同一执行内有空位就按题单补题，显示活动题号。保留作业排队、暂停、容器归属核验和逐题断点。

## Capabilities

### Modified Capabilities

- `evaluation-web`：设置、进度及暂停。
- `evaluation-offline`：有界并行答题和评分。

## Impact

涉及评测设置、作业 Worker、控制记录和批次执行器。独立离线重评、评分口径、模型与快照绑定保持原样。
