# 阶段 2 · 知识存储

## Why

阶段 1 已提供单文档和目录级校验。资产提案接入前，领域库需要能从空目录建立知识仓储，并验证和持久化独立的 YAML 文档。

## What Changes

- 提供以显式目录根为入口的文件仓储，初始化、扫描和按 ID 读取四类知识对象及变更记录。
- 为领域内调用提供单文档创建和同 ID 替换。写入前使用候选及目录规则校验即将落盘的 YAML，完整校验后再发布。
- 提案、审批、审计联动和跨文件事务分别由后续阶段接入。

## Capabilities

### New Capabilities

- `knowledge-storage`: 知识目录初始化、读取和经校验的单文档写入。

### Modified Capabilities

## Impact

- `packages/semantic-core` 新增仓储入口，复用现行 YAML 扫描、身份索引及目录校验。
- 使用临时目录和合成对象验收，DSH 插件无需为本阶段注册新工具或路由。
