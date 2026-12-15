# 历史兼容代码审查：迁移自 Myceloom 的知识契约

> 审查日期：2026-12-01
> 审查范围：`packages/semantic-core/`（schema、校验器、目录规则、变更规则）及其配套测试与文档
> 结论性质：本文记录阶段 1 基线的审查。后续实施见[契约版本收窄归档](../openspec/changes/archive/2026-12-01-narrow-contracts-to-current-version/proposal.md)。下文源码行号、样例数量和放行实验均对应变更前基线。
> Myceloom 的绝对路径来自原审查设备。本机复核使用 `E:\GitRepo\myceloom`，两处均以提交 `d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91` 为准。

> 后续决定已取代第 4.3 节对结算记录豁免的建议。更新提案在各状态下的要求见[现行目录校验规格](../openspec/specs/knowledge-contract-validation/spec.md)，改名条件见[维护规格](../openspec/specs/reference-safe-delete-and-rename/spec.md)。
>
> 阶段 3B 后已重新核对旧宿主字段和会话来源。现行契约已移除三个旧字段，并保留可选的 `dsh_session_id`。[自定义目录迁移](../packages/semantic-core/schema/README.md#自定义知识目录升级)

---

## 摘要

从 Myceloom 迁入的知识契约里，确实保留了为兼容 Myceloom 的**历史产物**而存在的代码。经逐条核实，这类代码**精确地是两条链路**：

| # | 链路 | 位置 | 本项目是否需要 |
| --- | --- | --- | --- |
| A | 指标契约的 1.0 / 2.0 / 3.0 三版本分支 | `metric.schema.json` + `src/metrics/` | 不需要 |
| B | 资产 / 字段的 4.0 历史快照放行 | `src/contract.ts` → `src/changes/deletion.ts` | 不需要 |

另有 3 处**文档与实现漂移**（文档描述了代码里不存在的行为），同样属于迁入残留，但与"历史兼容"无关。

同时被怀疑、但经核实**必须保留**的候选项有 6 类（重命名链、废弃语义、提案键白名单、`fs/` 工具、`*-removed.yaml` 负例、结算记录的提案键豁免）。

**排期判断：A 与 B 应合并为一个独立 change，在阶段 2（知识存储）开工之前完成。** 理由是阶段 2 会落地第一个写入路径，届时"契约接受多个版本"会从"宽容"变成"歧义"。详见第 5 章。

---

## 1. 背景

### 1.1 为什么做这次审查

本项目从 Myceloom 迁移知识框架。Myceloom 侧经历了多轮迭代，其契约层为了兼容自身**已填充的目录**，保留了大量"读旧产物"的分支。

本项目的起点与之根本不同：

> 新项目从空知识目录启动，第一条资产、提案、审批记录和快照都由新系统的实际操作产生。旧项目的资产、字段、指标、领域卡、历史会话、变更记录、材料原件与本地配置均在迁移范围之外。
> —— `openspec/changes/archive/2026-12-01-bootstrap-semantic-workbench/design.md:20`

> 旧实例的资产、会话、变更记录以及旧助手的读取和权限封装均在迁移范围之外。
> —— `AGENTS.md:9`

因此，本项目的迁移范围无需接收 Myceloom 的旧产物。基线的候选和目录入口仍接受一部分旧输入，因此删除兼容会改变可观察的校验行为，需要通过 OpenSpec 收窄契约。

### 1.2 剩余迁移阶段

按阶段 0 设计（`design.md:43-51`），剩余三个批次：

| 批次 | 交付 |
| --- | --- |
| 2 · 知识存储 | 空目录初始化、YAML 仓储、标识、索引与引用；**写入时复用批次 1 的验证** |
| 3 · 提案与审批闭环 | 打通**新资产**的创建提案、理由与证据、差异展示、批准、拒绝、留痕 |
| 4 · 完整变更追踪与恢复 | 扩展到其余对象及操作；覆盖人工编辑、删除、批量、快照、冲突、中断恢复 |

这个排期是第 5 章判断的主要输入。

### 1.3 审查边界

- **在范围内**：`packages/semantic-core/` 下的 schema、校验器、目录级规则、变更记录规则、模型清单，以及 `tests/`、`packages/semantic-core/schema/README.md`。
- **不在范围内**：DSH 插件与宿主集成（`packages/semantic-plugin/`）——已核实其不含任何兼容分支；Myceloom 侧的功能迁移取舍（属于后续批次的设计问题）。

---

## 2. 调查方法

### 2.1 证据来源的优先级

判断"某段代码是不是为兼容历史产物而保留"，不能只看代码长相。本次按以下优先级取证：

1. **Myceloom 自己的 OpenSpec 变更记录**（最高价值）。Myceloom 在 `openspec/changes/archive/` 下保留了每次契约演进的 Context / Decisions / Migration Plan。这些文档直接写明"为什么需要兼容分支"以及"兼容的对象是什么"。本次审查的核心结论全部有 Myceloom 一手文档支撑。
2. **本仓库的权威表述**。`AGENTS.md`、阶段 0 设计、现行规格 `openspec/specs/knowledge-contract-validation/spec.md`。
3. **代码与测试**。用于确认实现链路与覆盖面。
4. **运行时对照实验**。用于确认放行条件的确切边界（见 2.3）。

### 2.2 具体查了什么

| 手段 | 内容 |
| --- | --- |
| 全量通读 | `packages/semantic-core/src/` 全部 35 个文件（约 4 300 行）、六份 JSON Schema、两份模型清单 |
| 关键词扫描 | `兼容 / 历史 / 旧 / 遗留 / legacy / deprecat / obsolete / migration / 迁移 / 向后 / backward`，命中后逐条判定 |
| 契约与实现对拍 | 逐份 JSON Schema 的 `$id` / `required` / `properties` / `if-then-else` / `$defs` 结构展开，与 TypeScript 类型层逐项对照 |
| 调用链追踪 | 对每个疑似兼容符号（`HISTORICAL_MODEL_SCHEMA_VERSIONS`、`isLegacyMetricPending`、`allowHistorical`、`thread` / `tool_call_id`、`import_*`）做全仓库引用检索，区分"有生产者""有消费者""只有声明" |
| 样例分类 | 把 `schema/examples/` 下全部正反例按 `schema_version` 归类，统计旧版本样例占比 |
| 跨项目取证 | 比对本机 Myceloom 仓库 `/d/GitRepo/myceloom/`（基线提交 `d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91`）的变更记录与现行规格 |

### 2.3 运行时验证

对 4.0 放行的确切边界做了对照实验（Node v24.13.1，直接 import 仓库 TypeScript 源码，未修改任何文件），结果见 3.2.2。

---

## 3. 判定框架

在动手逐条判定之前，先确立一套分类标准。否则"带 history 字样""带多版本分支"都会被笼统归为遗留。

本次审查把迁入代码里的"宽松行为"分成四类：

```
┌───────────────────────────────────────────────────────────────────┐
│ 面向「过去」的兼容                                                │
│   依据：Myceloom 已有存量目录，这些分支让存量文档继续可读        │
│   本项目：从空目录起步，旧产物不在迁移范围内                       │
│   识别信号：分支绑定到具体的、历史版本号                          │
├───────────────────────────────────────────────────────────────────┤
│ 面向「未来」的兼容                                                │
│   依据：契约升版时，保护已结算的审计记录不被新规则否决            │
│   本项目：升到 4.2 时会真的用到 → 必须保留                        │
│   识别信号：规则不绑定具体版本号，而是"结算记录按其自身语境解释"  │
├───────────────────────────────────────────────────────────────────┤
│ 当前能力（不是兼容）                                              │
│   依据：这些行为在新目录里照样要发生                              │
│   识别信号：被阶段 2/3/4 的交付清单点名                            │
├───────────────────────────────────────────────────────────────────┤
│ 文档漂移                                                          │
│   文档描述了代码里不存在的行为（迁入时未同步、或描述的是上游事实） │
└───────────────────────────────────────────────────────────────────┘
```

**最关键的一条分界线**：

> 以兼容行为服务的数据和读写边界为判据。具体版本号是调查线索。4.0 白名单服务于上游存量，结算记录的提案键豁免保护本项目未来的审计记录。

---

## 4. 定位结果

### 4.1 结论 A：指标契约的三版本分支

#### 4.1.1 机制

`metric.schema.json` 是唯一一份带版本分支的契约（资产、字段、领域卡、变更记录均为单一 `const` 版本）：

```jsonc
// packages/semantic-core/schema/metric.schema.json:10
"schema_version": { "enum": ["1.0", "2.0", "3.0"] },

// :27-41  根级 if/then/else 按版本分三支
"if":   { "properties": { "schema_version": { "const": "1.0" } } },
"then": { "required": ["calculation"], "type": → $defs/HistoricalMetricType,
          "parent_metric_id": false, "parent_metric_ids": false, "formula": false },
"else": { "if": { "schema_version": "2.0" } → $defs/PreviousDefinitionShape
          else → $defs/DefinitionShape }
```

三代形态的实质差异：

| 维度 | 1.0 | 2.0 | 3.0（当前） |
| --- | --- | --- | --- |
| 原子类型名 | `base` | `base` | `atomic` |
| `calculation` | 所有类型必填 | 仅 `base` | 仅 `atomic` |
| `where` | 可选，挂在任何类型上 | `derived` 必填 | `derived` 单父必填 / 多父可选；`atomic`、`composite` 禁止 |
| 父级引用 | 无 | `parent_metric_id`（单数） | `parent_metric_ids`（数组，≥1，唯一） |
| `formula` | 禁止 | `composite` 必填 | `composite` 必填 |
| 多父派生 | 不可能 | 不可能 | 可能 |

#### 4.1.2 TypeScript 侧承载

| 位置 | 内容 |
| --- | --- |
| `src/metrics/metric.ts:3-5` | `METRIC_SCHEMA_VERSION="3.0"` / `PREVIOUS_METRIC_SCHEMA_VERSION="2.0"` / `LEGACY_METRIC_SCHEMA_VERSION="1.0"` |
| `metric.ts:111-115` | `LegacyMetricDefinition`（1.0：`calculation` 必填 + 可选 `where`） |
| `metric.ts:117-119` | `BaseMetricDefinition`（1.0 中 `type:"base"` 的收窄） |
| `metric.ts:126-130` | `PreviousDerivedMetricDefinition`（2.0：`parent_metric_id` 单数 + `where` 必填） |
| `metric.ts:151` | `ReadableMetricDefinition` = 三代定义的并集（供遍历解析函数使用） |
| `metric.ts:153-156` | `LegacyMetricDocument`（1.0 文档信封） |
| `metric.ts:158-163` | `MetricDocument` = 以 `schema_version` 判别的三段联合 |
| `metric.ts:165-167` | `isLegacyMetricPending()` = `schema_version==="1.0" && type!=="base"` |
| `metric.ts:187-195` | `collectMetricParents()` 先查 `parent_metric_ids` 再查 `parent_metric_id`（单复数兼容） |
| `src/metrics/dependency-graph.ts:52-54` | 被引用指标 pending → `METRIC_DEPENDENCY_NEEDS_DEFINITION` |
| `dependency-graph.ts:154` | `"calculation" in metric && !isLegacyMetricPending(metric)`（正确性守卫，防止 1.0 的 derived 被误当原子指标） |
| `dependency-graph.ts:160` | `"parent_metric_ids" in metric \|\| "parent_metric_id" in metric` |
| `dependency-graph.ts:238` | pending → `status()` 返回 `"needs_definition"` |
| `src/metrics/catalog-validation.ts:79` | 报错路径兼容单复数：`"/parent_metric_ids"` 或 `"/parent_metric_id"` |
| `src/api-types.ts:110` | `MetricStatus = "ready" \| "needs_definition" \| "invalid"` |
| `src/validation/load-schema.ts:8,113-120` | 加载期硬断言：metric schema 的版本 enum 必须**恰好**等于三个版本，否则抛 `SchemaLoadError` |

#### 4.1.3 判定依据（Myceloom 一手文档）

Myceloom 引入 3.0 时的迁移方案（`/d/GitRepo/myceloom/openspec/changes/archive/2026-11-23-support-atomic-metric-derivations/design.md`，"Migration Plan"）原文：

> 1. **同时支持 1.0、2.0 读取与 3.0 写入。** 读取、打开页面、预校验及原样保存均不得批量升级目录或生成无实质修改的审计。旧审计 before/after 和未结算记录按各自版本解释。
> 2. 无筛选旧 base 按同 ID 原子计算参与匹配和引用，实质更新写 atomic；2.0 单父转为一个元素的父列表；旧复合保留公式。**1.0 中缺少来源或公式的派生、复合继续按旧口径展示并标记待补全。**
> 3. 带筛选旧 base 在显式升级前按原版本解析……**编辑器引导用户选择同计算的无筛选原子指标，或先独立创建一个通用原子指标**；再以原 ID、原名称、原筛选将旧 base 保存为派生。

Myceloom 的现行规格（`openspec/specs/metric-catalog/spec.md:11, 203`）也把它写成硬要求：

> 新建和实质更新 SHALL 写入版本 `"3.0"`……**读取 SHALL 支持 1.0、2.0 和 3.0。**
> 系统 SHALL 支持按旧版本只读解析目录和审计快照。

**判定**：这套分支服务于 Myceloom 已有的 1.0／2.0 指标文档，支持继续读取并按需逐个升级。本项目从空目录起步，迁移范围排除这些存量。

#### 4.1.4 覆盖面

旧版本样例占了指标样例的大头：

| 目录 | 总量 | 3.0 | 2.0 | 1.0 | 其他 |
| --- | --- | --- | --- | --- | --- |
| `examples/metric/valid/` | 10 | 3 | 3 | 4 | — |
| `examples/metric/invalid/` | 8 | 3 | 1 | 3 | 1（9.9，测 `enum`） |

具体清单：

- valid（1.0）：`v1-order-count` / `nested-row` / `nested-where` / `window-ranking`
- valid（2.0）：`derived-order-count` / `composite-order-rate` / `legacy-filtered-root`
- invalid（1.0）：`empty-filter-group` / `non-string-filter-literal` / `unknown-operand-property`
- invalid（2.0）：`unknown-formula-node-property`

#### 4.1.5 一处必须注意的不对称

`src/changes/deletion.ts:22-27` 的历史版本白名单**只含 asset / field，没有 metric**：

```ts
const HISTORICAL_DOCUMENT_VERSIONS: Partial<Record<ChangeDocumentType, ReadonlySet<string>>> = {
  asset: historicalModelVersions,   // {"4.0"}
  field: historicalModelVersions,   // {"4.0"}
};
```

也就是说——**已结算变更记录里的 metric 快照今天能通过校验，纯粹是因为 `metric.schema.json` 本身接受 1.0 / 2.0**，而不是靠任何白名单。

这一点决定了清理方案：删除 1.0 / 2.0 后**不需要**给 metric 补历史白名单条目——本项目的写入路径只会产生 3.0（`change.schema.json` 的 `$defs/ImportMetrics` 已硬钉 `schema_version: const "3.0"`，见 `:446-453`）。补条目反而是把刚要删的历史兼容又请回来。

---

### 4.2 结论 B：资产 / 字段的 4.0 历史快照放行

#### 4.2.1 机制

```
src/contract.ts:8
  HISTORICAL_MODEL_SCHEMA_VERSIONS = ["4.0"]
        │
        ▼
src/changes/deletion.ts:19-27   historicalModelVersions / HISTORICAL_DOCUMENT_VERSIONS
        │
        ▼
src/changes/deletion.ts:29-41   isKnownHistoricalSnapshot(type, document)
        │                          └─ 只认 asset / field 两类
        ▼
src/changes/deletion.ts:44-59   documentSnapshotErrors(type, bundle, doc, { allowHistorical })
        │                          └─ 命中即 return [] —— 整份跳过校验
        ▼
src/changes/checks.ts:148       delete 记录的 apply.before，allowHistorical = (status === "applied")
src/changes/checks.ts:156       applied 记录的 apply.after，allowHistorical = true
        │
        ▼
src/changes/catalog-validation.ts:49-50   目录级透传
```

#### 4.2.2 运行时对照实验

对各种输入场景实测（有放行 / 无放行两种配置）：

| 场景 | 放行 | 不放行 |
| --- | --- | --- |
| applied create/update 的 `apply.after.schema_version = "4.0"` | 通过 | `CHANGE_AFTER_INVALID` |
| applied delete 的 `apply.before.schema_version = "4.0"` | 通过 | `CHANGE_BEFORE_INVALID` |
| applying delete 的 `before = "4.0"` | **不通过**（放行只给 `status==="applied"`） | 不通过 |
| pending delete 的 `before = "4.0"` | **不通过**（外层记录 schema 拒绝 pending delete） | 不通过 |
| 目录里的独立 asset / field 文档 4.0 | 不通过（`const: "4.1"`） | 不通过 |
| domain / metric 类型传 `"4.0"` | **不通过**（白名单不含这两类） | 不通过 |

4.0 放行作用于已应用非删除记录的 `apply.after` 及已应用删除记录的 `apply.before`。普通更新的 `apply.before` 仍可供重命名解析，只受外层对象约束。`applying` 非删除记录会产生待恢复诊断，基线不对其运行同样的后像校验。目录中的独立资产和字段仍受 4.1 的 `const` 约束。

#### 4.2.3 判定依据（Myceloom 一手文档）

Myceloom 做 4.0 → 4.1 时的设计（`/d/GitRepo/myceloom/openspec/changes/archive/2026-11-27-simplify-asset-schema/design.md`）：

Context 段：

> `catalog/changes/` 中有 **230 条 applied 记录，部分快照含本次要删除的字段并声明 `"4.0"`**。
> 现行 `catalog/assets/` 有 9 份文档、`catalog/fields/` 有约 300 份文档声明 `"4.0"`。

Decision 2：

> **历史快照按声明版本容忍，不回写。** `applied` 记录的 `apply.after` 与删除记录的 `apply.before` 只在快照声明的 `schema_version` 等于当前契约版本时按当前 schema 校验。旧版本快照视为历史事实，跳过当前 schema 与目录级引用校验……理由：变更记录是不可变审计历史。把 230 条历史快照批量改写为 4.1 既扩大 diff，也抹掉当时的契约事实。

Risks 段：

> 只对 `applied` / 已结算记录且 `schema_version` 命中**已知历史版本清单（当前为 `"4.0"`）**时放行。

**判定**：`["4.0"]` 保护 Myceloom 存量审计记录中的相关快照。本项目的变更记录从空目录开始累积，4.0 快照不在迁移范围内。

#### 4.2.4 一个值得记下的风险

该豁免的实现是 `return []`——**整份跳过校验**，不是"按 4.0 的 schema 校验"。因此一份结构完全损坏的 4.0 快照，也会被当作合法的删除前像接受下来（`deletion.ts:73-79` 只比对 `documentIdOf(before) === record.document.id`）。

在 Myceloom 那是"保留历史事实"的权衡；在本项目是纯粹的负担。

#### 4.2.5 覆盖面

全仓库 `4.0` 的命中里，代码与测试只有两处：`src/contract.ts:8`（白名单定义）、`tests/knowledge-catalog.test.mjs:307`（唯一依赖放行的测试行）。其余在 `schema/README.md:286,294` 的迁移章节里。**没有任何生产代码会产生 4.0 快照。**

> 复核命令见附录 B。注意直接搜 `schema_version: "1.0"` 会同时命中领域卡与变更记录——**那两类契约的当前版本本来就是 "1.0"**，与历史兼容无关。

---

### 4.3 被排除的候选项

以下 6 类也曾因"带历史味道"而被怀疑，逐条核实后确认**不属于历史兼容，必须保留**：

| # | 候选项 | 位置 | 排除理由 |
| --- | --- | --- | --- |
| 1 | 重命名链 / 历史删除判定 | `src/changes/rename-chain.ts` 全文 | 输入完全来自本项目自己的 applied update 记录，不涉及任何旧格式；阶段 0 设计把"重命名链"列为**批次 4 的交付项**（`design.md:49`）。其中的 "history" 指的是变更日志自身的时间线，不是旧版本契约 |
| 2 | 结算记录的提案键豁免 | `src/changes/checks.ts:109-128` | 注释明写"A key that was valid when the proposal was made can become unknown **after a contract change**"——**面向未来**。契约升到 4.2 时必需 |
| 3 | `deprecated` / `deprecated_at` / `deprecation_reason` / `replaced_by` | `data-asset.schema.json:96-112`、`common.schema.json:26-29`、`src/catalog/checks.ts:35-62`、`model.json` 的 `lifecycle` 分组 | 现行 4.1 契约的**当前语义**，且 `replaced_by` 参与实时血缘环检测。契约明确不要求 deprecated 必须带原因或替代（`schema/README.md:225-227`） |
| 4 | `src/changes/keys.ts` 的提案键白名单 | `:25-45` | 与 4.1 契约**逐项精确对齐**：契约有而白名单无 = 0，白名单有而契约无 = 0。4.0 时代的 `owner` / `sensitivity` / `contains_pii` / `access_notes` / `provenance` / `related_assets` **已在迁移时清理干净** |
| 5 | `src/fs/file-names.ts` 的 `.yml` 容忍 | `:16-21` | `.yml` 是**当前受支持的变体**（`schema/README.md:28,32,183` 明文写"`<id>.yaml` 或 `<id>.yml`"），不是旧格式兼容。`src/fs/entry-index.ts` 则是纯通用工具，无任何 legacy 分支 |
| 6 | `schema/examples/invalid/*-removed.yaml`（8 份） | `examples/invalid/` | **负例护栏**：断言现行 schema 必须拒绝 4.0 时代的字段（`owner` / `sensitivity` / `contains_pii` / `access_notes` / `provenance` / `related_assets` / 列级 `sensitivity` / `steward`）。实测失败 keyword 均为 `additionalProperties`，属于现行 `additionalProperties: false` 的回归断言，不构成任何兼容分支 |

另有两组**看似遗留、实为当前能力**的字段，经核实也不可删：

| 字段 | 位置 | 核实结论 |
| --- | --- | --- |
| `thread` / `tool_call_id` / `tool_item_index` | `change.schema.json:106-117`、`src/changes/types.ts:91-103` | 目前**全仓无生产者、无消费者**（`change.schema.json:292` 只在 `origin: human` 时禁止 `thread`）。但阶段 0 设计写明"**新提案可保存 DSH 提供的来源标识**"（`design.md:29`），且 `tool_call_id` 的用途是批次 4 的重复提交幂等 → **属于后续批次的待接线能力，不是历史遗留**。唯一可清理的是注释里"Absent on records predating the link"这半句历史措辞 |
| `import_fields` / `import_metrics` / `import_dependencies` / `fields_after` / `metrics_after` / `column_patch` / `review.automatic` | `change.schema.json:56-76,143-169,188-240` | 阶段 0 设计把"**批量**"、"**显式自动审批策略**"、"**单资产联合建档与血缘挂载**"列入批次 4（`design.md:49`）→ 后续批次要用 |

---

### 4.4 文档与实现漂移

三处文档描述了代码里**不存在**的行为，同样是迁入残留，但性质与"历史兼容"不同：

| # | 位置 | 文档声称 | 实现实际 |
| --- | --- | --- | --- |
| 1 | `schema/README.md:29` | 资产文件名规则 `<kind>__<id>__<hash8>.yaml` | 代码里完全没有实现（`src/` 全无 `__` 命名约定；`src/catalog/checks.ts` 无资产文件名断言） |
| 2 | `schema/README.md:78` | `update` 携带 `expectedHash`；`create` 携带 `expectedAbsent: true` | schema 与代码里都不存在这两个字段 |
| 3 | `schema/README.md:263` | "删除仍被资产列绑定的字段会被拒绝；允许字段暂时没有引用" | 当前代码无此规则（字段删除操作属批次 2/4 尚未实现） |

此外 `schema/README.md:284-306` 的三个"从 vX 迁移到 vY"章节描述的是 Myceloom 内部的 v2→v3→v4 演进，本项目从 4.1 起步。其中"从 v4.0 到 v4.1"一节同时是"为什么保留 4.0 快照"的解释——若采纳结论 B 的清理，该节需同步改写。

---

## 5. 排期判断

### 5.1 核心判据：清理的风险不在"读"，在"写"

清理动作改变的是**校验器接受什么**。在只有读路径时，多版本契约表现为"宽容"；一旦出现写入路径，它就变成"歧义"。

阶段 2 是第一个写入路径（阶段 0 设计：知识存储"写入时复用批次 1 的验证"）。届时仓储写入一份指标文档会调用 `validateCandidate("metric", doc)`，而当前契约对 1.0 文档返回 `ok`。仓储于是被迫回答一个契约没有回答的问题：

```
写入一份 schema_version: "1.0" 的指标文档
├─ 契约说 ok ──→ 写下去 ──→ 目录里新增旧版指标
│                  （合法 base 可被引用；1.0 非 base 的状态为 needs_definition，资产绑定会报 CATALOG_MISSING_METRIC）
└─ 仓储自己补一道"只准 3.0" ──→ 契约的宽容成为误导，契约之外多一份真相
```

这不是洁癖问题。三版本契约在写入路径落地后会持续产生歧义，而"这种情况实际不会发生"是无法靠测试证明的假设。

### 5.2 逐阶段耦合分析

| 阶段 | 与结论 A（metric 1.0/2.0）的耦合 | 与结论 B（4.0 放行）的耦合 | 现在清 vs 之后清 |
| --- | --- | --- | --- |
| **阶段 2 · 知识存储** | **强** —— 仓储写入复用批次 1 校验，写路径需要单一形状的契约 | 弱 —— 写出的快照都是 4.1，不触发放行 | **现在清**：否则仓储要自建版本闸门 |
| **阶段 3 · 资产创建提案闭环** | 弱 —— 该批次只做资产，不涉及指标文档 | 中 —— 产生 applied 记录与 `apply.before` / `apply.after` | 现在清：阶段 3 只做资产，清理不影响其范围 |
| **阶段 4 · 其余对象及操作** | **强** —— 指标提案、批量导入指标、快照恢复 | **强** —— `src/changes/deletion.ts` 要大改（删除留痕、快照、恢复） | 现在清：拖到阶段 4 会与大改撞在一起 |

两个"绝不能拖到阶段 4"的点：

- **结论 B 拖到阶段 4** → `src/changes/deletion.ts` 恰好是阶段 4 要大改的文件。在同一文件上既做大改又做收缩，冲突风险最高。
- **结论 A 拖到阶段 4** → 阶段 4 要做指标提案与批量导入指标，届时 `src/metrics/metric.ts`、`src/metrics/dependency-graph.ts` 会被同时改动。

### 5.3 为什么不能是"阶段之中"

AGENTS.md 的纪律是"一个可独立验收的结果对应一个 OpenSpec change"。在某个阶段 change 的**实施中途**插入契约收窄会带来三个问题：

1. 该阶段的验收场景要同时覆盖两件事，失败时无法定位；
2. 规格要在实施中途修订（"实施影响既定行为时，先修订场景并重新校验"），使正在实施的 change 前后规格不一致；
3. 收窄后旧测试的失败会淹没新功能本身的失败。

### 5.4 为什么不能更晚（"阶段 3 之后"）

阶段 3 只做资产，指标提案在阶段 4。等到阶段 3 结束才清理，阶段 4 的"指标提案 + 差异展示 + 批量导入 + 快照"就要在一套三分支契约上写：差异展示需要写跨版本对比的防御性逻辑（1.0 的 `base` 对 3.0 的 `atomic`），快照恢复需要处理"这份 metric 快照可能是哪个版本"。这些分支实际不会触发，但代码会长成那个样子。

### 5.5 结论

> **结论 A 与结论 B 应合并为一个独立 change，在阶段 2 开工之前完成。**

补充理由：

1. **现在是唯一的干净窗口**——没有活跃 change、没有在制品、零存量记录。再往后做，所有 diff 都要和阶段 2/3/4 的新代码混在一起。
2. **两条清理根因相同**（Myceloom 存量不可达），合并后论证一次、审阅一次、一个 spec delta。
3. **两条清理都影响目录快照验收**。指标快照经 `documentSnapshotErrors` 使用指标契约，同一目录入口也处理资产与字段的 4.0 放行。可在一个 change 中分别验证两项行为。

---

## 6. 建议

### 6.1 变更形态

建立一个独立 change（建议名 `narrow-contracts-to-current-version`），包含：

1. **移除结论 B**：删掉 `src/contract.ts` 的 `HISTORICAL_MODEL_SCHEMA_VERSIONS`，以及 `src/changes/deletion.ts`、`src/changes/checks.ts`、`src/changes/catalog-validation.ts` 中的 `allowHistorical` 分支与传参；`tests/knowledge-catalog.test.mjs:307` 的 4.0 快照改回 4.1。
2. **收敛结论 A**：
   - `metric.schema.json` 的版本使用 `const: "3.0"`，将 `$defs/DefinitionShape` 的约束提升到根（详见 6.2 风险 1）；
   - `src/metrics/metric.ts` 删除 `PREVIOUS_` / `LEGACY_` 版本常量、`LegacyMetricDefinition`、`BaseMetricDefinition`、`PreviousDerivedMetricDefinition`、`LegacyMetricDocument`、`isLegacyMetricPending`；`ReadableMetricDefinition` 收敛为 `MetricDefinition`；`collectMetricParents` 去掉 `parent_metric_id` 单数分支；
   - `src/metrics/dependency-graph.ts` 去掉三处 `isLegacyMetricPending` 分支与 `parent_metric_id` 单数判断；
   - `src/metrics/catalog-validation.ts:79` 的路径判断收敛为常量；
   - `src/api-types.ts:110` 的 `MetricStatus` 去掉 `"needs_definition"`；
   - `src/validation/load-schema.ts:113-120` 的加载期断言改为只认 `"3.0"`；
   - 将覆盖独立能力的旧样例改写为 3.0。已有原子订单数及特斯拉筛选派生覆盖两份重复样例。四份旧反例改写为 3.0 并同步 `expectations.json`。
3. **修正文档漂移**：`schema/README.md` 的 `:29` / `:78` / `:263` / `:284-306`，以及 `:9` / `:20` / `:186` / `:197` 的版本兼容表述。
4. **spec delta**：修改 `openspec/specs/knowledge-contract-validation/spec.md:15`：

   > 现状：五类根契约均可编译，资产与字段识别 4.1，领域卡与变更识别 1.0，**指标按对应分支校验 1.0、2.0、3.0**，未支持的版本产生错误
   >
   > 改为：五类根契约均可编译，资产与字段识别 4.1，领域卡与变更识别 1.0，**指标识别 3.0**，未支持的版本产生错误

### 6.2 实现时的四个风险点

**风险 1（最易静默出错）—— 根级约束提升**

`metric.schema.json:15` 的根 `properties.type` 目前只是裸的 `{"type": "string"}`；真正的枚举在 `$defs/DefinitionShape.properties.type`，而 `DefinitionShape` **只通过 else 分支被引用**。

```
现在的结构                          只删 if/then/else（错误做法）
┌────────────────────────┐        ┌────────────────────────┐
│ root.properties.type   │        │ root.properties.type   │
│   = {"type":"string"}   │        │   = {"type":"string"}   │  ← 约束全丢
├────────────────────────┤        ├────────────────────────┤
│ if 1.0 → Historical    │  ✂     │ (无分支)                │
│ else 2.0 → Previous    │  ✂     │                        │
│ else 3.0 → Definition  │  ✂     │                        │
└────────────────────────┘        └────────────────────────┘
```

必须把 `DefinitionShape` 的 `type` 枚举与 `required` / forbidden 约束提升到根（或整体 `allOf` 引用），否则 3.0 文档连 `type: "base"` 都能通过。

**风险 2 —— 修复提示依赖 schema 形状**

`src/validation/schema-pointer.ts:120-150` 的 `schemaAtPath` 只走根 `properties` / `items` / `additionalProperties`，**不进 `allOf` / `if-then-else` / `$defs`**。

`tests/knowledge-contract.test.mjs:96-102` 断言了 `expected === "enum<atomic|derived|composite>"` 与 `example === "atomic"`。已核对 `src/validation/error-details.ts:280-287`：这两个值取自 AJV 错误的 `params.allowedValues` 与 `allowed[0]`，**不依赖 schema 解析**，因此约束提升到根后断言仍然成立；`exampleFor` 的兜底值会从 `"text"` 变为 `"atomic"`，属预期变化。

**风险 3 —— 样例收敛时保留能力覆盖**

`metric.schema.json` 中 `Calculation` / `Expression` / `Operand` / `Window` / `FilterGroup` / `FilterPredicate` 全是**版本无关**的 `$defs`，3.0 与 1.0 共用。因此四份"看起来无等价物"的 legacy 样例都有 3.0 等价写法：

| legacy 样例 | 3.0 等价写法 | 依据 |
| --- | --- | --- |
| `legacy-filtered-root`（`base` + 根级 `where`） | **拆成两个文档**：`atomic`（无 filter）+ `derived`（`parent_metric_ids: [该 atomic]`，`where` = 原 filter） | 3.0 derived 单父必填 `where`（`metric.schema.json:64-68`）；Myceloom 迁移方案第 3 条规定的正是这个拆法 |
| `nested-row`（嵌套行级表达式） | `atomic` + `calculation.type: row` | `Operand` 可递归引用 `Expression`（`:163-168`） |
| `nested-where`（递归嵌套 where 组） | `derived` + 嵌套 `where` | `FilterPredicate` → `FilterGroup` 自递归（`:209-214`） |
| `window-ranking`（window 计算） | `atomic` + `calculation.type: window` | `Window` 版本无关（`:183-195`） |

嵌套行级、递归筛选、窗口计算和复合公式应有现行正例。用一个关联目录核对计算、依赖和字段引用，避免只靠单文档结构检查。`scripts/validate-schema.mjs:18` 还设置了样例数量下限：

```js
const minimums = { asset: [8, 19], field: [1, 1], domain: [2, 5], metric: [3, 3], change: [1, 1] };
```

基线 10 份正例里只有 3 份是 3.0。直接删除旧样例仍可达到数量下限，但会失去嵌套行级、递归筛选、窗口和复合公式的样例覆盖。已有 3.0 原子指标与特斯拉派生可替代重复的旧样例。

**风险 4 —— 不要顺手补 metric 的历史白名单**

见 4.1.5。`src/changes/deletion.ts:22-27` 的白名单不含 metric 是**正确**的现状：写入路径只会产生 3.0。删除 1.0 / 2.0 支持后不应补条目。

### 6.3 验收方式

按 AGENTS.md 的"按改动选择验证"表：

| 改动 | 验证方式 |
| --- | --- |
| 指标契约、模型清单、领域规则 | 编译受影响的契约；用正反例验证文档结构；构造关联文档检验目录级规则 |
| 变更记录与审批一致性 | 在临时目录走通写入入口，核对文档、快照和审计记录 |

具体到本 change：

1. `npm run validate:schema` 通过，指标正反例覆盖现行能力和预期错误；
2. 一份 1.0 指标与一份 2.0 指标在 `validateCandidate` 与 `validateCatalog` 下均被拒（错误可定位到 `/schema_version`）；
3. 已应用的 4.0 资产和字段创建后像、删除前像被拒，分别报告 `CHANGE_AFTER_INVALID` 或 `CHANGE_BEFORE_INVALID`。无效删除无法解释较早记录中目标缺失，旧指标后像也应被拒；
4. 3.0 指标的四项能力覆盖仍在：嵌套行级表达式、递归嵌套 where、window 计算、根级过滤（以 atomic + derived 两文档形式表达）；
5. 目录校验对正常 3.0 目录的输出不变（错误码集合不因 `METRIC_DEPENDENCY_NEEDS_DEFINITION` 消失而误报）。

### 6.4 可参照的先例

Myceloom 侧做过同类型的清理，可参考其 change 组织方式与"零引用证据"的准入规则：`/d/GitRepo/myceloom/openspec/changes/archive/2026-11-25-cleanup-dead-code-and-derive-tool-lists/proposal.md`（"死代码清理必须有零引用证据"、"清理不得改变可观察行为"）。

---

## 7. 待决事项

以下三项需要决策后才能起草 proposal：

| # | 事项 | 选项 | 倾向 |
| --- | --- | --- | --- |
| 1 | 结论 A 与结论 B 的清理是否合并为一个 change | 合并 / 拆成两个 | **合并**（根因相同、代码相邻、只做一次审阅） |
| 2 | 是否保留"上一版本放行"机制的扩展点 | 甲：完全删掉 `allowHistorical`，契约升版时再加回<br>乙：保留机制、白名单留空<br>丙：改为"结算记录一律跳过版本校验" | **甲**（符合 Myceloom 自身做法——白名单本就是在版本升级那一次写入的） |
| 3 | 文档漂移（4.4 节三条 + 迁移章节）是否并入同一 change | 并入 / 单独一个 | **并入**（零行为风险，同属迁入残留；但若希望本 change 严格只动行为，可拆出） |

另有一条建议单独确认：`src/changes/types.ts:91-95` 的注释中"Absent on records predating the link"这半句历史措辞，是否在本次一并改写——它描述的是 Myceloom 的存量，与本项目不符，但该字段本身属于批次 3/4 的待接线能力。

---

## 附录 A：证据索引

### A.1 本仓库

| 主题 | 位置 |
| --- | --- |
| 指标版本常量与类型 | `packages/semantic-core/src/metrics/metric.ts:3-5,111-119,126-130,151,153-163,165-167,187-195` |
| 指标依赖图中的兼容分支 | `packages/semantic-core/src/metrics/dependency-graph.ts:3,52-54,154,160,238` |
| 指标目录级路径兼容 | `packages/semantic-core/src/metrics/catalog-validation.ts:79` |
| 指标状态枚举 | `packages/semantic-core/src/api-types.ts:110` |
| 加载期版本断言 | `packages/semantic-core/src/validation/load-schema.ts:8,96-120,160` |
| 历史版本白名单与放行 | `packages/semantic-core/src/contract.ts:1-11`；`src/changes/deletion.ts:2,14-59,86-95`；`src/changes/checks.ts:17-21,146-164`；`src/changes/catalog-validation.ts:49-50` |
| 结算记录豁免（面向未来，须保留） | `packages/semantic-core/src/changes/checks.ts:109-128` |
| 提案键白名单 | `packages/semantic-core/src/changes/keys.ts:25-45`；`src/changes/proposal-keys.ts` |
| 重命名链（当前能力） | `packages/semantic-core/src/changes/rename-chain.ts` 全文 |
| 文件名与目录工具 | `packages/semantic-core/src/fs/file-names.ts:1-28`；`src/fs/entry-index.ts:1-35`；`src/fs/yaml-directory.ts:50-53` |
| 修复提示与 schema 指针 | `packages/semantic-core/src/validation/error-details.ts:280-287`；`src/validation/schema-pointer.ts:120-150` |
| 指标契约版本分支 | `packages/semantic-core/schema/metric.schema.json:10,15,27-41,44,45-79,80-102`；版本无关 `$defs`：`:141-150,163-168,183-195,196-214` |
| 变更契约的其余字段 | `packages/semantic-core/schema/change.schema.json:56-76,106-117,143-147,164-169,188-240,292,446-453` |
| 资产 / 字段契约 | `packages/semantic-core/schema/data-asset.schema.json:17-19,96-112,130-165`；`field.schema.json:10-12`；`common.schema.json:26-29` |
| 样例数量下限 | `scripts/validate-schema.mjs:18` |
| 测试 | `tests/knowledge-contract.test.mjs:27-32,35-53,88-91,96-102`；`tests/knowledge-catalog.test.mjs:205,240-271,307,319-320` |
| 规格 | `openspec/specs/knowledge-contract-validation/spec.md:15` |
| 阶段规划 | `openspec/changes/archive/2026-12-01-bootstrap-semantic-workbench/design.md:20,29,37,49`；`AGENTS.md:9` |
| 契约说明文档 | `packages/semantic-core/schema/README.md:9,20,29,78,108,153,186,197,225-227,259,263,284-306` |

### A.2 Myceloom 基线（`/d/GitRepo/myceloom/`，提交 `d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91`）

| 主题 | 位置 |
| --- | --- |
| 指标 3.0 的迁移方案（1.0/2.0 兼容的由来） | `openspec/changes/archive/2026-11-23-support-atomic-metric-derivations/design.md` → "Migration Plan" 1-3 条 |
| 指标现行规格（"读取 SHALL 支持 1.0、2.0 和 3.0"） | `openspec/specs/metric-catalog/spec.md:11,203` |
| 资产 4.0→4.1 的历史快照容忍（230 条 applied 记录的由来） | `openspec/changes/archive/2026-11-27-simplify-asset-schema/design.md` → Context 段、Decision 2、Risks 段 |
| 死代码清理的先例与准入规则 | `openspec/changes/archive/2026-11-25-cleanup-dead-code-and-derive-tool-lists/proposal.md` |

### A.3 运行时验证记录

对结论 B 的放行条件做了对照实验（Node v24.13.1，直接 import 仓库 TypeScript 源码，未修改任何文件），覆盖：applied create / applied delete / pending delete 三条路径，以及 domain / metric 类型的 4.0 输入、目录内独立 4.0 文档、8 份 `*-removed.yaml` 的实际失败 keyword 与 instancePath、`deprecated_*` 与 `unknown_status` 样例的通过情况。结果见 4.2.2。

---

## 附录 B：复现用命令

```bash
# 契约与样例
npm run validate:schema
npm run typecheck

# 目录校验（指向临时目录）
npm run validate:catalog -- "<catalog-root>"

# 结论 B：4.0 历史快照的全部命中（代码/测试只有 2 处，其余在 README 迁移章节）
rg -n '"4\.0"' packages/semantic-core/src tests packages/semantic-core/schema/README.md

# 结论 A：指标样例按版本归类（1.0/2.0 为 legacy，3.0 为当前）
rg -n 'schema_version' packages/semantic-core/schema/examples/metric/

# 兼容符号的全部引用
rg -n 'HISTORICAL_MODEL_SCHEMA_VERSIONS|isLegacyMetricPending|allowHistorical|parent_metric_id\b' \
  packages/semantic-core/src tests
```

> 注意：不要直接搜 `schema_version: "1.0"` —— 领域卡与变更记录的**当前**版本就是 "1.0"，与历史兼容无关。

Myceloom 侧的对照材料：

```bash
cd /d/GitRepo/myceloom
git log --oneline -1            # d0d8346
sed -n '/## Migration Plan/,/## Open Questions/p' \
  openspec/changes/archive/2026-11-23-support-atomic-metric-derivations/design.md
sed -n '/### 2. 历史快照按声明版本容忍/,/### 3./p' \
  openspec/changes/archive/2026-11-27-simplify-asset-schema/design.md
```
