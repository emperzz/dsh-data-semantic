## Why

BIRD 答题容器跨 Windows 文件共享层扫描 SQLite 快照时，部分常规查询耗尽 10 秒工具预算。将答题候选库按内容版本发布到 Docker Linux 本地卷，可以降低查询 I/O，并让同一版本跨题目和批次复用。

## What Changes

- 首次答题前发布批次已校验的候选数据库到 Docker Linux 本地卷。相同内容版本复用已发布的卷。
- 答题容器只读挂载该版本的候选库目录，保留现有发现 ID、隔离检查和查询预算。
- 宿主快照仍为评分、离线重评和重建本地卷的依据。已有批次无需改写计划。

## Capabilities

### New Capabilities

### Modified Capabilities

- `bird-offline-evaluation`：按版本发布和复用 Docker 本地答题快照，保持同一批次的答题与评分内容一致。

## Impact

- 答题容器启动、快照发布、启动错误反馈及 Docker 运行要求。
