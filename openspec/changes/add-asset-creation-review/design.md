## Context

阶段 2 的 `KnowledgeStore` 在目录写锁内校验即将发布的 YAML。待审创建记录要求目标资产缺席，已应用记录要求目标存在。创建资产和结算审批因此需要一次目录校验同时看到两个候选文件。[阶段 2 存储设计](../archive/2026-12-01-add-knowledge-storage/design.md)

参考 Myceloom 基线 `d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91` 的 `server/changes/proposals.ts`、`server/changes/review.ts`、`server/change-repository.test.ts` 及 `shared/ids/ulid.ts`。本批次采用完整资产创建候选及现有变更记录状态。测试从临时空目录开始。

## Goals / Non-Goals

本轮交付领域层的单资产创建提案、待审查询、批准和拒绝，以及同一批准请求的重试。阶段 3 的下一批次接入 DSH 项目工具和审阅页面，绑定宿主提供的来源并验证真实会话。多对象和多操作事务沿用阶段 4 排期。

## Decisions

1. 在 `KnowledgeStore` 提供 `submitAssetCreation`、`listAssetCreations`、`getAssetCreation`、`approveAssetCreation` 和 `rejectAssetCreation`。同一个存储实例可查询相关资产。待审记录的 `proposal` 是创建差异中的新增内容。变更 ID 由领域服务生成 ULID，候选资产 ID 由资产契约校验。证据沿用现有来源、说明和定位字段。
2. 提交时在同一写锁内校验候选资产的拟创建目录及待审文件。批准前，以新资产和结算记录的 YAML 同时投影，复用目录规则复核目标、引用及后像。拒绝只投影结算记录。领域方法在同一把锁内处理状态判定与发布，两个进程争用时沿用 `CATALOG_BUSY`。
3. 批准顺序为写 `applying` 记录、独占发布资产、写 `applied` 记录。沿用现行 schema 记录审批人、时间和后像。普通先写任一最终文件的方案会在中断后留下难以区分的资产冲突或缺失资产。通用事务日志可以覆盖更多操作，阶段 4 再按其范围设计。
4. 同一决策可以重试。若状态为 `applying`，使用原审批元数据和快照，重新校验最终目录。资产已存在时，核对实际文件路径及内容，匹配才结算，冲突保留现场。普通仓储写入在审批未结算时仍受目录校验约束。助手发起的单资产创建记录只经领域入口创建或变更，避免改写已审候选或审批历史。提交返回序列化后实际保存的记录。

## Risks / Trade-offs

- 逐文件发布期间，磁盘观察者可能看到已发布资产及 `applying` 记录，目录校验会报告待结算。恢复只覆盖本批次的单资产创建。
- 进程非正常退出可能遗留阶段 2 的 `.write-lock`。确认无活动写入者后可清理遗留锁，再按原变更 ID 重试批准。直接编辑文件需要与仓储写入错开。
