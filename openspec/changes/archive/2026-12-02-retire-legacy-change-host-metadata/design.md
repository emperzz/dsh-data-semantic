## Context

基线为本项目 `9df0e07` 和 Myceloom `d0d8346`。Myceloom 的 `server/changes/proposals.ts` 写入旧宿主元数据，`server/change-repository.ts`、`server/agent/dsh/tool-host.ts`、`tool-receipts.ts` 用调用标识及序号回填收据。本项目的专用提案工具只记录 DSH 会话标识，通用创建或替换入口则会持久化符合旧契约的输入。

## Decisions

收窄现行记录 1.0 的字段集。继续接受阶段 3A 的无会话记录和阶段 3B 的带会话记录。由使用自定义目录的部署在升级前做离线检查，避免给正常读写增加旧宿主分支。

## 存量盘点

- 当前进程的 `SEMANTIC_DSH_HOME`、`SEMANTIC_CATALOG_ROOT`、`DSH_HOME` 均未设置。项目 `.dsh/knowledge`、`.dsh/config-probe/knowledge` 和本机用户 `.dsh/knowledge` 不存在。
- 可定位的本机临时验收目录中，`semantic-pack-*/catalog` 的五类子目录均为空。`semantic-acceptance-*/acceptance data/{linked,invalid}/changes` 各有一份合成夹具，均无三个旧字段。检查项目 `.dsh` 与本机临时目录的 `*semantic*` 项下的变更 YAML，未找到其他记录。仓库内的 schema 样例属于夹具，未发现旧字段。
- 本机已知目录未发现项目生产变更记录。独立机器、未注册的 profile 和未暴露路径的自定义目录无法确认。

## Migration Plan

使用显式知识目录的实例按契约说明中的「自定义知识目录升级」执行。迁移只在停写后的目录副本移除三个顶层键，保留原件备份、变更 ID、会话标识、类型、状态、提案、理由、证据、审阅和快照。核对数量和数据，并通过新版目录校验后切换。失败时继续使用原版本及原目录。
