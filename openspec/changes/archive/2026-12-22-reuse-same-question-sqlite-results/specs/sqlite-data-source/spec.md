## ADDED Requirements

### Requirement: Windows SQLite 后台子进程

SQLite 读取与评分子进程在 Windows 上 SHALL 隐藏控制台窗口，继续独立执行并可在超时时被终止。

#### Scenario: 从后台宿主读取

- **WHEN** Windows 后台宿主启动 SQLite 子进程
- **THEN** 它通过 IPC 返回结果，运行期间不弹出终端窗口
