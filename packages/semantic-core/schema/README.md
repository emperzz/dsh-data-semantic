# 数据资产知识契约 v4.1

本目录定义"数据资产知识"条目的机器可校验契约：一个 YAML 文档描述一张表或一个视图（含物理列），物理列可用 `field_id` 绑定全局逻辑字段，用 `metric_id` 绑定该列存储的指标结果。知识变更的来源、理由与审核记录不写在文档里，而是记录在独立的变更日志 `catalog/changes/` 中。

契约使用 **JSON Schema 2020-12** 表达，知识条目使用 **YAML** 编写，参考实现为 TypeScript。契约本身与语言无关。

## 来源与版本

资源来自 Myceloom 提交 d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91。六份 schema 和两份模型清单保留原始字节。文档契约采用 JSON Schema 2020-12。资产、字段及两份清单使用 4.1，领域卡和变更记录使用 1.0，指标当前版本为 3.0，兼容 1.0 和 2.0。逻辑 URI 在本地注册并解析。

## 文件布局

```
schema/
  common.schema.json          # 公共定义：资产 ID、字段 ID、枚举、EvidenceSource 等
  data-asset.schema.json      # 资产文档根 schema
  field.schema.json           # 逻辑字段文档 schema
  change.schema.json          # 变更记录 schema
  domain.schema.json          # 领域卡片文档 schema
  metric.schema.json          # 指标定义文档 schema，当前 3.0，兼容 1.0 和 2.0
  model.json                  # 资产维度清单：分组、标签与说明
  field-model.json            # 字段编辑器清单：分组、语义类型标签/例子/类型提示
  README.md                   # 本文件：维度字典与约束说明
  examples/valid/*.yaml       # 必须通过校验的样例
  examples/invalid/*.yaml     # 必须失败、且失败原因符合预期的样例
  examples/invalid/expectations.json
  examples/{field,domain,metric,change}/  # 字段、领域卡、指标、变更记录正反例
catalog/fields/*.yaml         # 字段目录：一字段一文件，文件名 <id>.yaml 或 <id>.yml
catalog/assets/*.yaml         # 资产目录：文件名 <kind>__<id>__<hash8>.yaml
catalog/changes/*.yaml        # 变更日志：一变更一文件，文件名 <ULID>.yaml
catalog/metrics/*.yaml        # 指标目录：一指标一文件，文件名 <id>.yaml 或 <id>.yml
catalog/domain/*.yaml         # 一张领域卡一文件，文件名 <id>.yaml 或 <id>.yml
```

## 快速使用

需要 **Node.js 24.9 或更高版本**（脚本直接运行 TypeScript，依赖原生 type stripping）。

```bash
npm ci
npm run validate:schema                  # 编译 schema，验证五类正反例与模型覆盖
npm run validate:catalog -- <catalog-root> # 只读校验指定目录
npm run typecheck          # 校验脚本的 TypeScript 类型
```

`validate:schema` 核对结构契约和模型清单覆盖；`validate:catalog` 同时覆盖目录级约束（字段存在性、唯一性、引用完整性、变更记录一致性等）。脚本输出会明确标注约束范围。

## 外部校验器如何加载

`data-asset.schema.json`、`field.schema.json`、`domain.schema.json`、`change.schema.json` 和 `metric.schema.json` 通过逻辑 `$id` 跨文件引用 `common.schema.json`。外部校验器需要在编译前注册所有本地 schema。

在本工作区可通过 Node.js 模块入口加载全部契约和清单。

```js
import { loadSchemaBundle, loadKnowledgeModels, validateCandidate } from "dsh-semantic-core";

const bundle = loadSchemaBundle();
const models = loadKnowledgeModels(bundle);
const report = validateCandidate("asset", {}, { bundle, source: "asset draft" });
```

变更 schema 还会按逻辑 ID 引用字段和指标 schema。Ajv 参考实现启用格式校验，并允许条件分支的 required 引用在根层声明的属性。

JSON Schema 的 `pattern` 在 Ajv 与 zod 中保持一致；4.1 的 `ColumnName` 使用 ASCII 字母/数字与 BMP 非 ASCII 区间，而不使用 `\p{...}`：后者在未加 `u` 标志的引擎中会退化为字面量，导致合法列名被拒绝。Python `re` 的 `$` 可在末尾换行前匹配、`\s` 集合也略有差异，Python 校验器不应依赖与 Ajv 完全相同的尾部/空白语义。

## 核心原则

1. **缺省 = 未知，不是默认值。** 未写 `status` 表示生命周期未知（不是 `active`）；未写 `columns[].nullable` 表示可空性未知（不是 `false`）；未写 `columns[].is_primary_key` 表示主键属性未知（不是 `false`）；未写 `refresh_frequency` 表示刷新频率未知（不是 `unknown`）。读取方不得补默认值。
2. **只允许契约中定义的字段。** 所有对象层级 `additionalProperties: false`，拼写错误会直接校验失败。
3. **语义只维护一份。** 列的 `description`、`semantic_type` 与 aliases 属于逻辑字段；物理列只描述表内形状。跨表关系由共享 `field_id` 推导，不再有 `columns[].references`。
4. **结构合法不等于知识完整或正确。** 本契约只保证结构与类型；完整性由独立规则评估，正确性与来源由变更日志与人工审核保障。
5. **契约版本化。** 资产与字段文档必须声明 `schema_version: "4.1"`。领域卡和变更记录使用 `"1.0"`，新指标使用 `"3.0"`。不兼容变更通过提升版本号表达。

## 变更记录

变更记录位于 `catalog/changes/<ULID>.yaml`，每条记录都必须显式包含 `operation`，可取 `update`、`create` 或 `delete`。`update` 的 `proposal` 是"顶层维度 → 新值"的对象，值为 `null` 表示删除该维度；应用时只写提案覆盖的维度。`create` 的 `proposal` 是完整文档，允许身份字段，目标必须不存在；`apply.before` 省略。`evidence[].source` 复用 `EvidenceSource` 枚举：`ddl | documentation | data_owner | query_log | agent_inference | ticket | other`。

记录状态：`pending | applying | applied | rejected`。人工直改自动生成 `applied` 记录，agent 提案以 `pending` 进入审核队列；审核以当前最新文档为对比对象。`update` 通过携带 `expectedHash`；`create` 通过携带 `expectedAbsent: true`，目标在审核期间出现时返回 `CHANGE_TARGET_EXISTS`。`create` 提案只能通过或驳回，不支持修改后通过。这些写入和审批语义来自 Myceloom 基线。当前领域包执行只读验证。

## 逻辑字段字典

字段文档位于 `catalog/fields/<id>.yaml`（或 `.yml`），序列化顺序为 `schema_version`、`id`、`name`、`aliases`、`description`、`semantic_type`、`enum_values`。

| 字段 | 必填 | 规则 |
|---|---|---|
| `schema_version` | 是 | 常量 `"4.1"` |
| `id` | 是 | 26 位大写 ULID `^[0-9A-HJKMNP-TV-Z]{26}$`；创建后不可变 |
| `name` | 是 | `^[a-z][a-z0-9_]*$`；全局唯一 |
| `aliases` | 否 | 非空字符串数组，元素唯一，每项 ≤ 64 字符；允许跨字段重复，允许等于其他字段的 name；只用于检索 |
| `description` | 否 | 非空字符串；被所有绑定列共享 |
| `semantic_type` | 是 | `identifier \| measure \| dimension \| enum \| temporal \| text \| other` |
| `enum_values` | 否 | 有序 `{value, label?}[]`；`value` 非空且同一字段内唯一，`label` 可选且非空；`semantic_type: enum` 时必填且至少一项，其他类型禁止出现 |

### 语义类型

| 值 | 标签 | 一句话判断 | 例子 |
|---|---|---|---|
| `identifier` | 标识 | 唯一标识一个实体或一条记录 | `order_id`、`customer_id` |
| `measure` | 度量 | 可加总、求均值或做算术运算的数值 | `amount`、`quantity` |
| `dimension` | 维度 | 用于分组、筛选或分类的属性；值本身可理解，或由维表/字典表维护，或集合开放 | `city_name`、`country`、`event_type` |
| `enum` | 枚举 | `dimension` 的特化：取值为编码或缩写，脱离取值清单无法理解；集合封闭可穷举，且数仓内无字典表 | `order_status`、`gender` |
| `temporal` | 时间 | 表示日期、时间点或时间区间 | `order_date`、`created_at` |
| `text` | 文本 | 自由文本或非结构化描述 | `comment`、`address` |
| `other` | 其他 | 无法归入以上类别 | `payload` |

判别顺序固定为 `identifier` → `measure` → `temporal` → `text` → 可分组属性（值自明、有维表/字典表或集合开放取 `dimension`；编码且封闭可穷举且无字典表取 `enum`）→ `other`。有维表的高基数实体（如 `city_id`）按实体键归 `identifier`，其描述属性（如 `city_name`）归 `dimension`。

`flag` 已删除：布尔语义由物理 `data_type` 表达。`timestamp` 已并入 `temporal`。

## 资产维度字典

### 1. 身份

| 字段 | 必填 | 规则 |
|---|---|---|
| `schema_version` | 是 | 常量 `"4.1"` |
| `id` | 是 | `^[A-Za-z0-9_][A-Za-z0-9_.-]*$`；`database` 存在时为 `database + "." + table_name`，缺省时等于 `table_name`；不允许冒号 |
| `kind` | 是 | `table \| view`；仅作属性，不进入 id |
| `table_name` | 是 | `^[A-Za-z0-9_][A-Za-z0-9_-]*$`；单段物理表名 |
| `source_system` | 是 | 非空，如 `mysql`、`hive`、`clickhouse` |
| `database` | 否 | `^[A-Za-z0-9_]([A-Za-z0-9_.-]*[A-Za-z0-9_-])?$`；可含点分段，不允许首尾点 |
| `display_name` | 否 | 非空字符串 |
| `tags` | 否 | kebab-case 字符串数组，元素唯一 |

### 2. 语义

| 字段 | 必填 | 规则 |
|---|---|---|
| `description` | 否 | 有值时至少 10 个字符 |
| `domain` | 否 | 非空字符串 |
| `business_process` | 否 | 非空字符串 |
| `usage_notes` | 否 | 非空字符串数组，元素唯一；每项为 Markdown 源文本，可长可短 |

### 3. 结构

| 字段 | 必填 | 规则 |
|---|---|---|
| `columns` | 是 | 至少 1 个物理列 |
| `columns[].field_id` | 条件必填 | 26 位大写 ULID，指向逻辑字段 |
| `columns[].metric_id` | 条件必填 | 指标 ULID，指向该列存储的指标结果 |
| `columns[].name` | 是 | `^(?!\s+$)[A-Za-z0-9_\- \u0080-\uD7FF\uE000-\uFFFF]+$`；同一资产内唯一 |
| `columns[].data_type` | 是 | 非空字符串，保留 DDL 原样 |
| `columns[].nullable` | 否 | 布尔；缺省表示未知 |
| `columns[].is_primary_key` | 否 | 布尔 |
| `grain` | 否 | 至少 3 个字符，描述"一行代表什么" |
| `grain_columns` | 否 | 非空的列名分组。同组列共同唯一标识一行，每组单独成立。目录检查列名存在及组间重复。 |
| `partitioning` | 否 | `{keys: string[], type?: string}`，`keys` 至少 1 个且唯一 |

每列恰好提供 `field_id` 或 `metric_id` 之一，二者互斥（不得同时提供，也不得同时缺省）。结果绑定沿用资产粒度，计算依赖由指标定义维护。

列名允许字母、数字（含中文等 BMP 非 ASCII 字符）、空格、下划线与连字符，覆盖 snake_case、camelCase、PascalCase、kebab-case 与中文等写法；点、引号、方括号、`$` 等符号以及全空白名不合法。`table_name` 与 `database` 的规则保持不变。

列级 `description`、`semantic_type`、`references`、`tags`、`sensitivity` 已删除；前两者属于字段，关系由共享 `field_id` 推导。

### 4. 生命周期

| 字段 | 必填 | 规则 |
|---|---|---|
| `status` | 否 | `active \| deprecated \| draft` |
| `refresh_frequency` | 否 | `realtime \| hourly \| daily \| weekly \| monthly \| quarterly \| ad_hoc`；缺省表示未知，不写 `unknown` |
| `deprecated_at` | 否 | ISO 日期 `YYYY-MM-DD`；仅 `deprecated` 或状态未知时允许 |
| `deprecation_reason` | 否 | 非空字符串；仅 `deprecated` 或状态未知时允许，非必填 |
| `replaced_by` | 否 | 资产 ID；仅 `deprecated` 或状态未知时允许，非必填 |

### 5. 血缘

| 字段 | 必填 | 规则 |
|---|---|---|
| `upstream` | 否 | 上游引用列表，每条**恰选一种形态**：`{asset_id, note?}`（已建档）或 `{locator, note?}`（未建档）；只存上游，下游由上游反推 |
| `upstream[].asset_id` | 二选一 | 已建档资产的稳定标识；参与存在性与自引用校验 |
| `upstream[].locator` | 二选一 | 尚未建档的上游物理库表名（模式与资产 ID 相同）。语义为"上游真实存在但尚未纳入目录"，与**缺省（不声明上游）语义不同**；不参与存在性校验，但命中已建档 id 时报 `CATALOG_LOCATOR_RESOLVED`，须改用 `asset_id` 形态 |

### 6. 质量

| 字段 | 必填 | 规则 |
|---|---|---|
| `known_issues` | 否 | `{description, severity?, since?, reference?}[]`；severity 为 `low \| medium \| high` |
| `quality_notes` | 否 | 非空字符串 |

## 指标字典

指标文档位于 `catalog/metrics/<id>.yaml`（或 `.yml`）。一个文件描述一个指标，文件名中的 `id` 必须与文档一致。

| 字段 | 必填 | 规则 |
|---|---|---|
| `schema_version` | 是 | 新定义使用 `"3.0"`，目录和历史仍可读取 `"1.0"` 和 `"2.0"` |
| `id` | 是 | 26 位大写 ULID `^[0-7][0-9A-HJKMNP-TV-Z]{25}$`；由服务端生成，创建后不可变 |
| `name` | 是 | 至少包含一个非空白字符；目录内按去除首尾空白并 NFC 归一化后的小写值唯一 |
| `aliases` | 否 | 字符串数组；用于检索 |
| `description` | 否 | 字符串 |
| `type` | 是 | `atomic \| derived \| composite` |
| `calculation` | 原子指标 | 计算口径见下表 |
| `parent_metric_ids` | 派生指标 | 至少一个来源指标 ID，互不重复，指向原子或派生指标 |
| `where` | 单父级派生指标必填，多父级可选 | 有序递归条件组。派生文档保存本层新增条件，每层条件组整体以 AND 合并 |
| `formula` | 复合指标 | 有序公式树，至少直接引用两个不同的指标 ID |

公式节点包含 `kind`。指标节点用 `{kind: metric, metric_id}` 绑定 ID。常量节点用 `{kind: number, value}` 保存有限数值的十进制文本。运算节点用 `{kind: binary, operator, left, right}` 保存二元四则运算和左右操作数。公式树最多 128 层。1.0 保留原字段计算和可选筛选。2.0 保留基础指标（base），派生指标使用单数 parent_metric_id 并提供 where，复合指标使用公式。

### 计算口径

| 字段 | 必填 | 规则 |
|---|---|---|
| `calculation.type` | 是 | `row \| aggregate \| window`；决定可用函数表 |
| `calculation.expression.function_id` | 是 | 非空字符串；必须存在于该计算类型的函数表 |
| `calculation.expression.operands` | 是 | 有序操作数；行级函数可嵌套表达式，聚合/窗口函数只接受 `{field_id}`；数量与去重由语义校验执行，顺序按提交保留 |
| `calculation.window.partition_by` | 否 | 逻辑字段 ID 数组；同一窗口内不得重复 |
| `calculation.window.order_by` | 否 | `{field_id, direction}`；`direction` 为 `ASC \| DESC`；排名与前后行取值函数要求提供 |

`window` 只允许出现在 `calculation.type: window`。行级函数树与 WHERE 条件组各最多 128 层（根节点计为第一层）。

### 筛选条件

| 字段 | 必填 | 规则 |
|---|---|---|
| `where.conjunction` | 是 | `AND \| OR` |
| `where.conditions` | 是 | 至少 1 项；每项是字段条件或另一个非空条件组 |
| `condition.field_id` | 是 | 逻辑字段 ID；必须指向有效字段 |
| `condition.operator` | 是 | `= \| <> \| > \| >= \| < \| <= \| IS NULL \| IS NOT NULL` |
| `condition.value` | 否 | `{type: text \| number, literal}`；`IS NULL`/`IS NOT NULL` 时省略；比较操作必须提供，`number` 的 `literal` 须为合法有限数值 |

指标所有对象层级同样拒绝未知属性。函数与计算类型的组合、参数数量与去重、窗口分区/排序、WHERE 字面量与字段引用属于目录级语义校验。

## 条件约束（schema-level，已实现）

1. `status: deprecated` 时，`replaced_by` 与 `deprecation_reason` 均可选；不要求二者之一。
2. `status: active` 或 `status: draft` 时不得出现 `deprecated_at`、`replaced_by` 或 `deprecation_reason`。
3. `status` 缺省时允许携带废弃信息，因为状态未知不等于活跃。
4. 所有对象层级不允许未定义字段。

## 变更记录约束（schema-level，已实现）

1. `origin: agent` 时必须有 `proposal` 与 `rationale`；`origin: human` 时不得包含 `proposal`。
2. `status: pending` 必须是 agent 提案，且不含 `review` 与 `apply`。
3. `status: applying | applied` 必须包含 `apply`；agent 记录还必须包含 `review`，结果为 `approved` 或 `approved_with_edits`。
4. `status: rejected` 必须包含 `review`，结果为 `rejected`，且不含 `apply`。
6. `apply.after` 必填；初始导入记录可省略 `apply.before`。
7. `operation: create` 时 `proposal` 为完整文档，`apply` 存在时不得包含 `apply.before`。
8. `operation: update` 时 `proposal` 不得包含身份字段；`create` 允许身份字段。
9. 变更记录缺少 `operation` 时，schema 校验失败。

## Catalog-level 约束（由 `validate:catalog` 实现）

以下规则需要看到整个目录，由共享目录校验实现：

1. 全目录内资产 `id` 唯一。
2. `database` 存在时 `id == database + "." + table_name`；缺省时 `id == table_name`。
3. 同一资产内字段名唯一。
4. 引用目标存在：`upstream` 的 `asset_id` 形态、`replaced_by` 指向的资产必须存在。
5. 禁止资产自引用（`asset_id` 形态）。
6. 每个已提供的 `columns[].field_id` 必须指向字段目录中的有效字段，每个已提供的 `columns[].metric_id` 必须指向指标目录中的有效指标。
7. 字段目录内 `id` 与 `name` 全局唯一。
8. `upstream[].locator`（未建档形态）豁免存在性检查；命中已建档资产 id（含文档自身 id）时报 `CATALOG_LOCATOR_RESOLVED`，须改用 `asset_id` 形态。
9. 同一字段内 `enum_values[].value` 唯一（`value` 相同、`label` 不同也算重复）。
10. 每个 `grain_columns` 组的列名必须属于本资产的 `columns[].name`。
11. 同一资产内 `grain_columns` 组不得重复，列填写顺序不影响判定。

指标目录的目录级规则：文件名与 `id` 一致；`id` 与归一化名称唯一；`calculation` 的函数必须属于对应计算类型，参数数量、去重字段、窗口分区/排序与 WHERE 字面量须通过语义校验；行级函数树与 WHERE 条件组各最多 128 层；所有字段引用必须指向有效逻辑字段。

变更记录的文件名必须与 id 一致，目标存在性按操作和状态校验。pending create 要求目标不存在，applied create 和 update 要求目标存在，rejected create 允许目标不存在。已应用变更的 after 按目标文档的契约校验，已结算资产和字段快照兼容 4.0。删除记录核对 before 快照及目标 ID。applying 记录会产生待恢复诊断。

存在性判断会先沿重命名链解析：`applied` 的 update 记录若 `apply.before.id` 与 `apply.after.id` 不同，即构成一条重命名边。旧 id 按记录创建时间之后的边逐跳解析到当前 id；没有对应 applied 重命名记录的旧 id 仍视为不存在，因此重命名必须留痕。变更列表的 `documentId` 过滤同样按解析后的归属匹配。

删除仍被资产列绑定的字段会被拒绝；允许字段暂时没有引用。alias 重复不产生错误。

## 样例

- `examples/valid/orders.table.yaml`：完整订单表，覆盖大多数可选维度。
- `examples/valid/minimal.table.yaml`：只含根级必填字段的最小文档。
- `examples/valid/order_summary.view.yaml`：视图。
- `examples/valid/deprecated_asset.yaml`：带废弃原因的废弃资产。
- `examples/valid/deprecated_with_replacement.table.yaml`：带替代资产的废弃资产。
- `examples/valid/deprecated_without_reason.yaml`：仅声明 deprecated、没有替代资产和原因的废弃资产。
- `examples/valid/uppercase_table_name.table.yaml`：大写物理名允许。
- `examples/valid/unknown_status.table.yaml`：状态未知但已知废弃时间。
- `examples/valid/mixed_column_names.table.yaml`：camelCase、PascalCase、kebab-case、带空格与中文列名。
- `examples/invalid/*.yaml`：每个只违反一条约束；预期失败关键字见 `expectations.json`。
- `examples/metric/valid/window-ranking.yaml`：窗口排名，覆盖分区与排序。
- `examples/metric/valid/nested-where.yaml`：有序嵌套 WHERE。
- `examples/metric/valid/nested-row.yaml`：嵌套行级表达式。
- `examples/metric/invalid/*.yaml`：每个只违反一条指标约束；预期失败关键字见 `expectations.json`。

资产样例中的 `field_id` 引用仓库 `catalog/fields/` 内的字段；`validate:schema` 只检查 ULID 格式，存在性由 `validate:catalog` 在真实目录中检查。

## 从 v4.0 迁移到 v4.1

- `schema_version` 从 `"4.0"` 升到 `"4.1"`，资产与字段文档同步。
- 删除资产级 `owner`、`sensitivity`、`contains_pii`、`access_notes` 与列级 `sensitivity`；模型清单移除 responsibility 与 governance 分组。
- 物理列名规则放宽为 `^(?!\s+$)[A-Za-z0-9_\- \u0080-\uD7FF\uE000-\uFFFF]+$`，覆盖 camelCase、PascalCase、kebab-case、空格与中文；点、引号、方括号、`$` 等符号仍不合法。
- 已结算变更记录保留 4.0 资产快照，不按 4.1 schema 回写；`change.schema.json` 直接引用的字段快照（`import_fields`、`apply.fields_after`）仅同步版本戳到 4.1。
- 现行 `catalog/assets/` 与 `catalog/fields/` 文档迁移到 4.1。

## 从 v3.0 迁移到 v4.0

- `schema_version` 从 `"3.0"` 升到 `"4.0"`，资产与字段文档同步。
- 删除文档内 `provenance`；来源、理由与验证记录改存 `catalog/changes/`。
- `common.schema.json` 的 `ProvenanceSource` 改名为 `EvidenceSource`，仅用于变更记录。
- 模型清单移除 provenance 分组；资产编辑器与字段编辑器不再提供溯源输入。
- 每份现有文档生成一条初始 `applied` 变更记录，旧 provenance 转为该记录的 `evidence`。

## 从 v2.0 迁移到 v3.0

- 每列新增 `field_id`，指向 `catalog/fields/` 中已维护的字段。
- 列级 `description`、`semantic_type` 上移到字段；同一概念只保留一个字段。
- `columns[].references` 删除；跨表关系由共享 `field_id` 表达。
- 列级 `tags` 删除；如需标签，继续使用资产级 `tags`。
- `semantic_type: timestamp` 改为 `temporal`；`flag` 改为 `dimension` 或 `other`。

## 契约演进

- 不兼容变更必须提升 `schema_version` 并更新对应 Schema 的版本规则。变更记录使用独立的 `change.schema.json`。
- 新增可选字段属于兼容变更，仍需同步更新本 README、样例、模型清单与校验脚本。
- 任何对维度语义的修订必须先更新 `openspec/changes/**` 中的设计/规格，再改 schema。
