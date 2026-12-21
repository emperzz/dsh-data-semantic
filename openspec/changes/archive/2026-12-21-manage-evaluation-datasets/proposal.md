## Why

BIRD Dev 已有独立工作台，但准备数据仍需手动下载、解两层包并在两个页面输入路径。阶段二 A 要让所有者在正式页取得可核验的评测资源，避免残包、错绑目录和重复下载。

## What Changes

- 在正式工作台的评测页提供固定版本 BIRD Dev、KaggleDBQA 和 EntSQL 的来源、许可、下载、进度、诊断与重试。只有 BIRD Dev 可进入评测实例。
- **BREAKING** BIRD 工作台固定从同一检出的受管目录取题、候选库和说明，设置只需选模型，维护只需授权单库或全部候选库。移除手填路径和旧登记选源。
- 一次性复用本机 BIRD 原始资料，核对运行状态，保留可恢复原件。无需历史知识、会话和批次迁移。其他数据集、通用扩展接口、新答题与评分策略均不在本次范围。

## Capabilities

### New Capabilities
- `evaluation-datasets` 管理三套固定数据集的下载、校验、发布及状态。

### Modified Capabilities
- `evaluation-environment` 从受管 BIRD 候选集授权维护，维持实例隔离。
- `bird-web-evaluation` 取消工作台中可变的题库路径，沿用模型登记、控制库和冻结执行流程。

## Impact

涉及正式启动器、本机所有者服务、BIRD 设置与来源解析、数据源及评测页面、流式 ZIP 依赖、使用文档和相邻测试。下载文件留在 Git 忽略的评测目录。独立离线 CLI 的显式输入不变。
