## Why

当前独立评测实例只存在于本机。旧学校与金融实验包无法承接当前 KaggleDBQA 的抽样、维护划分和执行结果。

## What Changes

- 用一次性、可校验的数据快照和离线恢复脚本替换旧实验包。当前检出的程序负责还原。
- 接手机只需准备同版本受管数据，再按现行评测流程配置模型与镜像。

## Capabilities

### New Capabilities

- `evaluation-handoff` 交接此次独立评测进度。

### Modified Capabilities

无。

## Impact

影响 handoff 目录与使用说明。沿用当前评测格式、权限、运行限制和宿主入口。
