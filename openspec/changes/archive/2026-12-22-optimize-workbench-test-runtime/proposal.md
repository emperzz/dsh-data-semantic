## Why

本机每次启动真实 DSH 都会重复加载数十份同版 Zod。快测、SQLite 和存储组还会串行等待多个互相独立的子进程。

## What Changes

- 合并 npm 锁文件里满足相同约束的 Zod 副本，减少宿主及浏览器启动开销。
- 调整独立场景的调度，验证完整组耗时、退出码和故障覆盖。

## Capabilities

### Modified Capabilities

- `development-tests`：明确并行执行时的隔离和真实故障验证条件。

## Impact

涉及 npm 安装树、测试入口和相邻用例。锁定的 DSH 宿主和前端需要通过真实启动验收。
