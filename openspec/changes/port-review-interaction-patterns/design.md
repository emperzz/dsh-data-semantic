## Context

本变更是 [语义工作台视觉与审阅体验改进路线图](../../../docs/workbench-visual-roadmap.md) 五个变更之一。开工前先读该文档的"共享事实"与"变更清单与执行顺序"两节，确认本变更的前置是否已就绪。

### 现有实现

| 文件 | 行数 | 现状 |
| --- | --- | --- |
| `packages/semantic-plugin/src/asset-diff.tsx` | 59 | 按顶层键并排渲染 `before` 与 `after` 两个 `<pre>`，表格只有"变更前 / 变更后"两列，没有键级对比 |
| `packages/semantic-plugin/src/proposal-reviews.tsx` | 255 | 审阅详情，20 处内联样式对象与 5 个复用常量；错误列表是纯文本，无定位 |
| `packages/semantic-fullpage/src/asset-form.tsx` | 266 | 表单控件带 `data-field-path`，错误定位靠 `CSS.escape` 在该属性上逐级回退查找（`:223-231`），点击后 `scrollIntoView` 加 `focus`，无视觉反馈 |

### 可用的数据

| 场景 | 差异基线 | 差异结果 |
| --- | --- | --- |
| 资产创建提案 | 空对象 | `proposal`（完整候选） |
| 资产更新提案 | `proposal_base` | `candidate`（详情接口已返回，见 `review-api.ts:11`） |
| 指标提案 | `proposal_base`（更新）或空对象（创建） | `candidate`（`review-api.ts:13`） |
| 人工编辑 | `apply.before` | `apply.after` |

领域层已有 `assetUpdateCandidate` 与 `metricProposalCandidate`（`applyDimensionPatch(proposal_base, proposal)`）用于计算候选，因此差异的两端在客户端与宿主侧都可得。

### 参照实现

Myceloom（对照基线 `d0d8346`）的审阅侧包含四组可移植资产：

| 文件 | 行数 | 内容 |
| --- | --- | --- |
| `web/src/lib/change-leaf-diff.ts` | 503 | 叶子级差异：数组配对、顺序变化识别、`added`/`removed`/`changed` 三态、按分区分组并计数、每项带 `jumpPath` |
| `web/src/lib/review-anchor.ts` | 107 | 表单定位：路径逐级回退候选、`data-field-path` 选择器、滚动加聚焦、`data-review-flashed` 1500 毫秒闪烁反馈 |
| `web/src/lib/model-fields.ts` | — | 校验错误到分区的归类，含目录级错误码到分区的映射 |
| `web/src/components/review/ReviewDiffPanel.tsx` | 355 | 变更摘要面板：分区计数、折叠展开、上一条与下一条导航、点击定位、其他待审提案对同一路径的冲突值并显 |

另有 `web/src/lib/review-draft.ts`（281 行）提供差异为空判定与批准条件判定，`web/src/hooks/useReviewDraft.ts`（466 行）提供审阅会话状态机。

**不移植** `useReviewDraft` 的存储策略：Myceloom 全局零持久化（`localStorage`、`sessionStorage`、`indexedDB`、`cookie` 在 `web/src` 下零命中），状态全在 URL query 与 `useState`，刷新即丢草稿。DSH 已归档的 `fullpage-asset-workflow` 规格要求"切换后保留选择和未保存表单，重新载入后恢复页签和选择"，两者冲突。存储策略保留 DSH 现有的 `browser-state.ts` 方案，只移植差异计算与批准条件判定。

`change-leaf-diff.ts` 依赖 `@shared/changes/merge.ts` 的 `deepEqual` 与 `identityKeys`、`@shared/document.ts` 的 `isPlainObject`。这两处对应 DSH 的 `packages/semantic-core/src/changes/keys.ts` 与 `packages/semantic-core/src/document.ts`，均为已迁移的纯函数。

## Goals / Non-Goals

**Goals:**

- 差异以叶子路径呈现，能区分新增、删除与修改，能识别数组元素的配对与顺序变化。
- 差异按契约分区分组并显示计数，支持折叠展开与上一条、下一条导航。
- 差异条目与校验诊断可定位到对应表单控件，并有可见的定位反馈。
- 校验错误按分区归类，分区显示错误计数。
- 审阅详情并显其他待审提案对同一路径的冲突取值。
- 批准操作受门控约束。

**Non-Goals:**

- 不改变批准与拒绝的最终语义：批准仍写完整快照，仍复用原审阅记录与结算流程；门控只约束"何时允许点批准"。
- 不移植 Myceloom 的导入预览、依赖变更确认与批量导入相关能力，那些依赖 DSH 领域层尚未暴露的接口。
- 不实现域级审阅页，域管理由后续独立变更交付。
- 不改动领域契约、写入规则与既有接口路径。

## Decisions

1. **差异计算做成纯函数模块，与渲染分离。**

   新增 `packages/semantic-plugin/src/leaf-diff.ts`，导出：

   ```ts
   export type ChangeKind = 'added' | 'removed' | 'changed'
   export interface LeafChange {
     path: string            // 实例路径，形如 /columns/0/notes
     jumpPath: string        // 定位用路径，元素被删除时回退到父路径
     groupKey: string        // 所属分区标识
     label: string           // 字段标签，取自契约元数据
     parentLabel?: string    // 所属数组元素的展示名
     kind: ChangeKind
     before?: unknown
     after?: unknown
   }
   export interface ChangeGroup { key: string; changes: LeafChange[]; counts: Record<ChangeKind, number> }
   export interface LeafDiff { groups: ChangeGroup[]; changes: LeafChange[] }
   ```

   与 Myceloom 的同名模块保持同构，便于对照与后续补齐。纯函数便于用构造样例覆盖测试，也便于被 `align-fullpage-shell-visuals` 之外的变更复用。

2. **数组按标识配对，不按下标硬比较。**

   Myceloom 的配对用 `identityKeys` 从对象里取稳定标识（如资产列的 `name`）。DSH 侧 `packages/semantic-core/src/changes/keys.ts` 已迁入同类能力。

   配对规则：数组元素若都能取到稳定标识，则按标识配对，标识只在前出现记为新增、只在后出现记为删除、标识相同则比较其属性；无法取到稳定标识时退化为按下标比较。配对结果额外计算顺序变化：配对后的前侧下标序列不单调递增即为顺序变化，单独记一项。

   理由：资产列、粒度列组、上游、已知问题都是数组，整维度替换后下标会整体平移，按下标比较会把"加了一列"误报成"所有列都改了"。

3. **差异的分区归属与字段标签取自契约元数据。**

   `groupKey` 与 `label` 来自 `derive-asset-sections-from-model` 变更引入的契约元数据接口：分区由 `model.json` 的 `groups` 决定，字段标签由 `fields` 决定，路径匹配沿用该变更确立的路径匹配器。

   依赖关系：本变更在 `derive-asset-sections-from-model` 之后实施。若该变更未先行，本变更可退回用现有硬编码标签完成分组，路径匹配器与标签来源在后续统一。

4. **定位反馈采用属性闪烁，属性名与既有约定一致。**

   移植 `review-anchor.ts` 的机制：目标元素加 `data-review-flashed="true"`，1500 毫秒后移除；样式表为该属性提供可见的高亮。

   理由：与 Myceloom 一致，且不依赖动画库；用属性而非内联样式便于样式表统一控制，也便于测试通过属性断言定位结果。

5. **诊断路径与差异路径共用同一个路径匹配器。**

   `derive-asset-sections-from-model` 变更已把 `asset-form.tsx:223-231` 的 `CSS.escape` 逐级回退查找合并进匹配器。本变更直接复用，不另建一套路径解释。

6. **分区错误计数由诊断路径与分区映射得到。**

   校验诊断的 `path` 形如 `/columns/0/notes` 或 `/description`；契约错误码（如目录级重复列、缺失字段引用、缺失上游引用）在契约元数据之外，需要一张错误码到分区的映射表。

   映射表按 Myceloom `model-fields.ts` 的做法建立：结构性错误（重复列、缺失字段或指标引用）归入结构分区；路径以 `/upstream` 开头的归入血缘分区；以 `/replaced_by` 开头的归入生命周期分区；根级缺失或未知属性归入该字段所属分区，无对应字段时归入语义分区。

7. **兄弟提案冲突并显的数据来源是既有列表接口。**

   资产审批页已经并行拉取创建提案列表与更新提案列表（`asset-reviews.tsx:31-32`）。当前详情所审阅的提案若为 `pending`，同文档的其他 `pending` 提案即兄弟提案；把兄弟提案的候选与当前候选按同一路径对比，对同一路径给出不同取值的路径列出双方取值。

   不新增接口。理由：`asset-creations` 与 `asset-updates` 两个列表接口返回的 `document` 与 `status` 足以定位兄弟提案，候选内容由各自的 `proposal` 与 `proposal_base` 可算。

   限制：列表接口返回的是摘要（`Pick<..., 'id' | 'document' | 'status' | 'created_at'>`），不含候选全文。因此兄弟提案的冲突值需要额外读取兄弟提案详情，或扩展列表接口返回候选。

   决策：**扩展列表接口的返回体**，让待审条目同时带上 `proposal` 与 `proposal_base`。理由是避免对每个兄弟提案发一次详情请求，且待审列表规模有限（Myceloom 侧一次取 200 条）。该扩展只增加响应字段，不改变既有字段与路径。

8. **批准门控的条件集合。**

   参照 Myceloom 的 `canApproveReview`，DSH 侧的门控条件为：

   | 条件 | 判定 |
   | --- | --- |
   | 记录状态可决 | `status` 为 `pending` |
   | 差异非空 | 叶子级差异中存在至少一项 `added`、`removed` 或 `changed` |
   | 校验新鲜且通过 | 最近一次校验针对当前候选且无错误 |
   | 无未解决冲突 | 不存在兄弟提案对同一路径给出不同取值的路径 |
   | 非忙碌 | 无正在进行的写入或结算 |

   任一条件不满足时批准按钮禁用，并在按钮附近给出不满足的原因。现有行为中批准按钮仅按 `status` 判断，其余条件是新增约束。

   理由：现有实现允许用户在候选与当前基线不符时点批准，冲突只在写入时才报错（`asset-updates` 场景"基线冲突"）。门控把冲突提前到审阅阶段暴露，减少一次往返。

   风险：门控可能因校验数据过期而误禁。缓解：校验结果与候选内容绑定，候选变化即置为过期；界面明确提示"需要重新校验"。

9. **不移植导入预览与依赖变更确认。**

   Myceloom 的 `ImportPreview.tsx` 与 `useReviewDraft` 的导入分支依赖 `import_fields`、`import_metrics`、`importToken`、`dependencyChanges` 等服务端机制，DSH 领域层虽有 `import_fields` 与 `import_metrics` 字段但未在审阅接口暴露。本变更不引入这部分界面，避免出现不可用的控件。

10. **实施按五个可独立验收的阶段推进，每阶段可单独结束一个会话。**

    | 阶段 | 内容 | 可验收点 |
    | --- | --- | --- |
    | 1 | 叶子级差异纯函数与单元测试 | 样例文档的差异条目与分组计数正确 |
    | 2 | 差异呈现改造：分组、计数、折叠、导航 | 审批页与指标页签呈现叶子级差异 |
    | 3 | 定位与闪烁反馈、分区错误计数 | 点击差异条目与诊断能定位并高亮控件 |
    | 4 | 兄弟提案冲突并显与列表接口扩展 | 同文档两条待审提案的冲突路径可见 |
    | 5 | 批准门控 | 条件不满足时批准不可用并给出原因 |

## Risks / Trade-offs

- **[差异口径变化影响既有审阅记录的解释]** → 前后快照与审批写入结果不变，只改变呈现粒度。既有归档记录的差异仍可按前后快照查看。
- **[扩展列表接口返回体会增大响应体]** → 只对 `pending` 条目附带 `proposal` 与 `proposal_base`；待审规模有限，增量可控。
- **[门控把冲突提前暴露，可能改变既有验收场景]** → `fullpage-asset-workflow` 规格中"直改冲突后从同一会话重提"场景要求旧提案可拒绝且显示基线冲突。门控后该场景的批准按钮不可用、拒绝仍可用，与规格一致，但需要在浏览器回归中重新确认。
- **[路径匹配依赖契约元数据，缺失时分组退化]** → 契约元数据不可用时退回现有硬编码标签与顶层分组，差异条目仍全部呈现。
- **[数组配对依赖稳定标识，标识重复时结果不稳]** → 资产列的 `name` 在契约内唯一，契约校验会拒绝重复列名。配对结果异常时退化为按下标比较。

## Migration Plan

1. 先落纯函数与单元测试，不动界面。
2. 再逐阶段替换呈现与定位，保留旧组件直到新组件通过验收。
3. 最后启用门控。

回滚只需把审阅详情切回原有组件，无数据迁移、无接口路径变更；列表接口的扩展字段为新增，客户端忽略即可。
