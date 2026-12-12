## Why

固定题单和轮次分配都依赖首次 A，抽样确认还会直接发起答题。所有者无法先冻结输入，再决定只测 B 或逐批补齐另一策略。

## What Changes

- **BREAKING** 固定和抽样确认只生成批次。抽样按冻结进度推进，模型答题需要选择策略并显式启动。
- 同批次每个策略建立一份执行。保留中断续跑、失败重试、补判分、离线重评、历史执行与已有比较。
- 现有结果与重评按单一策略标明来源，整轮分配量和各策略的判分量分开显示。
- P0 仅调整完成上述操作必需的页面。P1 批次策略总览与逐题下钻、P2 整轮多策略总览与跨批对照、P3 扩展策略和分析留待后续。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bird-web-evaluation` 变更批次受理、轮次推进、执行选择与报告来源。
- `bird-offline-evaluation` 区分冻结输入与可运行计划。

## Impact

涉及 semantic-eval 的计划与执行、semantic-plugin 的持久控制、轮次、worker 和查询，以及 semantic-fullpage 的评测入口。历史文件保持原位，新增记录写入原管理目录。验收仅使用临时运行目录和合成数据。
