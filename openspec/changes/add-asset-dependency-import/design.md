## Context

单资产创建当前按 import_fields 的有无分流，领域契约已预留 import_fields、import_metrics、import_dependencies 及快照对应字段。单资产审批仍处理没有 import_fields 的记录。对照 Myceloom d0d8346 的包内指标和依赖确认语义。

前端参考 `AssetReviewEditor.tsx`、`ImportPreview.tsx` 和 `ReviewDiffPanel.tsx`。审阅内分组显示资产、拟建字段和指标与已存在依赖。依赖复核和确认靠近决定区，多文件待恢复反馈沿用工作台的结算状态。证据按[逐阶段前端对照与验收](../../../docs/workbench-visual-roadmap.md#逐阶段前端对照与验收)记录。

## Goals / Non-Goals

支持新资产与至少一个新字段联合建档，并可一并建新指标。一个包有一次人工审阅与结算。批量条目、已有下游挂载及独立指标提案仍走各自入口。

## Decisions

1. 生产者使用带真实来源会话的专用提交入口。新记录统一含 import_fields、import_metrics、import_dependencies；纯字段包的 import_metrics 为 []，字段加指标包为非空，依赖清单可以为空。旧记录的读取不按新写入规则重写。
2. import_fields 和 import_metrics 保存待审新建定义；import_dependencies 保存所引用既有字段和指标的类型、ID、名称及内容指纹。预览和审批消费这些字段，在确认与写锁下验证既有依赖和新建目标。apply.after 保存资产，fields_after 和 metrics_after 保存实际拟发布成员，apply.import_dependencies 保存实际复核过的依赖清单。工作台展示待审输入、当前依赖变化和结算结果。
3. 批准以同一 ID 持久化多文件意图、成员目标和快照，验证全量目录投影后按依赖顺序发布，最后一次结算。中断后按成员完整内容及路径识别未发布、已发布或分歧；匹配的已发布成员保留原字节。未结算批次在受管界面标为待恢复，部分文件不得作为已完成的知识供其他受管写操作使用。
4. 单资产创建、独立批量和联合包分别走契约分流，拒绝包外成员、身份不符及通用入口伪造或覆盖。可共用的分步发布、目录投影与成员验证应供之后的血缘批次复用。

## Alternatives considered

1. 纯字段包和带指标包使用两套新状态结构会产生重复消费者和恢复路径；新写入统一使用同一结构。
2. 只确认引用 ID 会遗漏已有定义的变化；保留内容指纹与工作台依赖差异。
3. 把每个成员作为独立可批准项无法保障新资产和依赖是一个结算单元；共享唯一意图与审阅。
4. 直接复用单资产审批写入口会绕过包内前提；按 import_fields 分流并验证专用生产者。

## Risks / Trade-offs

磁盘逐文件发布可能处于部分完成状态。应验收重启后的成员判定、同名争用、无法恢复的明确诊断及已发布字节，并独立审阅。

## Migration Plan

先确定记录形状及纯字段和字段加指标样例，再实现预览、锁内校验与恢复，最后从真实 DSH 提交联合包并人工审阅。
