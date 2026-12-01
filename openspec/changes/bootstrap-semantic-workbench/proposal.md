# 建立 DSH 语义工作台的开发入口

## Why

Myceloom 已有文件目录、审阅流程和 DSH 助手。新仓库希望让 DSH 直接承载语义工作台，首先需要验证锁版宿主可以加载独立业务插件，并承载从浏览器到宿主的最短调用链。

## What Changes

- 规划项目本地启动、独立运行目录与可安装的语义 bundle。
- 规划原生侧栏入口、中央主面板、服务状态读取和返回原会话。
- 明确后续目录、提案、证据及真实数据迁移的先后次序。当前只形成设计、场景和待办。

## Capabilities

### New Capabilities

- `semantic-workbench`：加载与打开语义工作台，读取宿主端状态。

## Impact

阶段 0 实施将新增项目依赖、bundle、插件及启动入口。在干净环境和临时 DSH_HOME 上验收。真实 catalog 的写入与迁移在后续 change 中处理。
