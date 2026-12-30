# 数据资产知识契约

本目录定义"数据资产知识"条目的机器可校验契约：一个 YAML 文档描述一张表或一个视图（含物理列），物理列可用 `field_id` 绑定全局逻辑字段，用 `metric_id` 绑定该列存储的指标结果。知识变更的来源、理由与审核记录不写在文档里，而是记录在独立的变更日志 `catalog/changes/` 中。

契约使用 **JSON Schema 2020-12** 表达，知识条目使用 **YAML** 编写，参考实现为 TypeScript。契约本身与语言无关。

## 来源

资源最初迁自 Myceloom 提交 d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91。逻辑 URI 在本地注册并解析。

## 文件布局

```
schema/
  common.schema.json          # 公共定义：资产 ID、字段 ID、枚举、EvidenceSource 等
  data-asset.schema.json      # 资产文档根 schema
  field.schema.json           # 逻辑字段文档 schema
  change.schema.json          # 变更记录 schema
  domain.schema.json          # 领域卡片文档 schema
  metric.schema.json          # 指标定义文档 schema
  model.json                  # 资产维度清单：分组、标签与说明
  field-model.json            # 字段编辑器清单：分组、语义类型标签/例子/类型提示
  README.md                   # 本文件：维度字典与约束说明
  examples/valid/*.yaml       # 必须通过校验的样例
  examples/invalid/*.yaml     # 必须失败、且失败原因符合预期的样例
  examples/invalid/expectations.json
  examples/{field,domain,metric,change}/  # 字段、领域卡、指标、变更记录正反例
catalog/fields/*.yaml         # 字段目录：一字段一文件，文件名 <id>.yaml 或 <id>.yml
catalog/assets/                # 一资产一文件，校验器扫描 .yaml 和 .yml
catalog/changes/*.yaml        # 变更日志：一变更一文件，文件名 <ULID>.yaml
catalog/metrics/*.yaml        # 指标目录：一指标一文件，文件名 <id>.yaml 或 <id>.yml
catalog/domain/*.yaml         # 一张领域卡一文件，文件名 <id>.yaml 或 <id>.yml
```

仓储新建字段、指标、领域卡和变更记录时使用 `<id>.yaml`。新建资产使用 `<kind>__<ID 前 160 字符>__<完整 ID 的 SHA-256>.yaml`，区分大小写不同的资产 ID。读取使用文档 ID，替换沿用已有文件的路径。

## 快速使用

运行环境见[项目 README](../../../README.md#本地开发)。脚本直接运行 TypeScript，依赖原生类型擦除。

```bash
npm ci
npm run validate:schema                  # 编译 schema，验证五类正反例与模型覆盖
npm run validate:catalog -- <catalog-root> # 只读校验指定目录
npm run typecheck          # 校验脚本的 TypeScript 类型
```

`validate:schema` 核对结构契约和模型清单覆盖；`validate:catalog` 同时覆盖目录级约束（字段存在性、唯一性、引用完整性、变更记录一致性等）。脚本输出会明确标注约束范围。

## 外部校验器如何加载

`data-asset.schema.json`、`field.schema.json`、`domain.schema.json`、`change.schema.json` 和 `metric.schema.json` 通过逻辑 `$id` 跨文件引用 `common.schema.json`。外部校验器需要在编译前注册所有本地 schema。

在本工作区可通过 Node.js 模块入口加载契约并检查清单覆盖。`loadKnowledgeModels(bundle)` 的 `asset.coverage` 和 `field.coverage` 分别给出映射数、总数、未映射和过时路径。分组与字段帮助从原始清单读取。

```js
import { loadSchemaBundle, loadKnowledgeModels, validateCandidate } from "dsh-semantic-core";

const bundle = loadSchemaBundle();
const { asset, field } = loadKnowledgeModels(bundle);
console.log(asset.coverage, field.coverage);
const report = validateCandidate("asset", {}, { bundle, source: "asset draft" });
```

变更 schema 还会按逻辑 ID 引用字段和指标 schema。Ajv 参考实现启用格式校验，并允许条件分支的 required 引用在根层声明的属性。

外部校验器应按 Unicode 码点执行 `ColumnName` 的 `pattern`。Ajv 默认使用 `u` 标志，可以区分增补字符和孤立的代理码元。

## 文件仓储

`new KnowledgeStore(catalogRoot)` 在显式目录下初始化五类子目录。`list(kind)` 和 `get(kind, id)` 从磁盘读取。找不到 ID 时 `get` 返回 `undefined`。通过 `getKnowledgeSchema("field").model` 可读取分组和 `semantic_types`，资产模型同理可查分组。候选约束由 schema 和校验诊断给出。

人工创建和更新字段、领域卡或指标使用 `editKnowledgeObject`，资产使用 `createAsset` 和 `editAsset`。每次新操作生成一个变更 ID，重试沿用原 ID 与请求内容。操作者由可信宿主提供。更新时传入读取时的完整文档作为基线。助手提交提案后由相应工作流审阅和发布。

```js
import { generateUlid, KnowledgeStore } from "dsh-semantic-core";

const store = new KnowledgeStore(catalogRoot);
const target = { kind: "field", documentId: fieldDocument.id, by: owner };
store.editKnowledgeObject({ ...target, id: generateUlid(Date.now()), after: fieldDocument });
const before = store.get("field", fieldDocument.id);
store.editKnowledgeObject({
  ...target, id: generateUlid(Date.now()), before,
  after: { ...before, description: "订单的稳定标识" },
});
const history = store.listDocumentHistory("field", fieldDocument.id);
```

仓储在发布单个 YAML 前验证拟更新的整个目录。校验和写入冲突通过 `KnowledgeStorageError.diagnostics` 报告。并发调用者收到 `CATALOG_BUSY` 时可在锁释放后重试。`STORAGE_COMMITTED_LOCK` 表示文档已发布，写锁仍需处理。写入要求文件系统支持同目录硬链接和重命名。

## 核心原则

1. **缺省 = 未知，不是默认值。** 未写 `status` 表示生命周期未知（不是 `active`）；未写 `columns[].nullable` 表示可空性未知（不是 `false`）；未写 `columns[].is_primary_key` 表示主键属性未知（不是 `false`）；未写 `refresh_frequency` 表示刷新频率未知（不是 `unknown`）。读取方不得补默认值。
2. **只允许契约中定义的字段。** 所有对象层级 `additionalProperties: false`，拼写错误会直接校验失败。
3. **语义只维护一份。** 列的 `description`、`semantic_type` 与 aliases 属于逻辑字段；物理列只描述表内形状。跨表关系由共享 `field_id` 推导，不再有 `columns[].references`。
4. **结构合法不等于知识完整或正确。** 本契约只保证结构与类型；完整性由独立规则评估，正确性与来源由变更日志与人工审核保障。

## 变更记录

变更记录位于 `catalog/changes/<ULID>.yaml`，每条记录都必须显式包含 `operation`，可取 `update`、`create` 或 `delete`。`update` 的 `proposal` 是"顶层维度 → 新值"的对象，值为 `null` 表示删除该维度。应用时只写提案覆盖的维度。`create` 的 `proposal` 是完整文档，允许身份字段。发布创建时目标必须不存在，`apply.before` 省略。

`evidence[].source` 使用 [EvidenceSource](common.schema.json) 枚举。用户在会话中直接提供的信息和澄清统一记为 `user`，与用户身份无关。实际查阅的材料另记为 `documentation`。完整分类和出处写法见[来源库](../../semantic-plugin/skills/source-library.md#证据逐条对应结论)。

记录状态为 `pending | applying | applied | rejected | withdrawn`。被替代状态由后继记录推导。受管变更通过专用领域入口写入，批准和人工维护在同一目录写锁内核对基线、写入意图、发布文档并结算记录。

## 逻辑字段字典

字段文档位于 `catalog/fields/<id>.yaml`（或 `.yml`），序列化顺序为 `id`、`name`、`aliases`、`description`、`semantic_type`、`enum_values`。

| 字段 | 必填 | 规则 |
|---|---|---|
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
| `columns[].name` | 是 | 按 [`ColumnName`](common.schema.json) 保留物理列原名，例如 `Free Meal Count (K-12)`。同一资产内唯一。 |
| `columns[].data_type` | 是 | 非空字符串，保留 DDL 原样 |
| `columns[].nullable` | 否 | 布尔；缺省表示未知 |
| `columns[].is_primary_key` | 否 | 布尔 |
| `grain` | 否 | 至少 3 个字符，描述"一行代表什么" |
| `grain_columns` | 否 | 非空的列名分组。同组列共同唯一标识一行，每组单独成立。目录检查列名存在及组间重复。 |
| `partitioning` | 否 | `{keys: string[], type?: string}`，`keys` 至少 1 个且唯一 |

每列恰好提供 `field_id` 或 `metric_id` 之一，二者互斥（不得同时提供，也不得同时缺省）。结果绑定沿用资产粒度，计算依赖由指标定义维护。

按[物理列名规则](../../../openspec/specs/knowledge-contract-validation/spec.md)填写结构中的原名，包括空格和标点。比如 YAML 用 `name: '#单号'` 避免井号被当成注释。列名 `Net "USD"` 在 YAML 中写作 `name: 'Net "USD"'`，在 SQLite 中可引用为 `t."Net ""USD"""`。半角点号保留给限定名，真实含点列也无法登记。遇到这种来源应报告限制，不能删字符、丢列或用别名代替。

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
| `id` | 是 | 26 位大写 ULID `^[0-7][0-9A-HJKMNP-TV-Z]{25}$`；由服务端生成，创建后不可变 |
| `name` | 是 | 至少包含一个非空白字符；目录内按去除首尾空白并 NFC 归一化后的小写值唯一 |
| `aliases` | 否 | 字符串数组；用于检索 |
| `description` | 否 | 字符串 |
| `type` | 是 | `atomic \| derived \| composite` |
| `calculation` | 原子指标 | 计算口径见下表 |
| `parent_metric_ids` | 派生指标 | 至少一个来源指标 ID，互不重复，指向原子或派生指标 |
| `where` | 单父级派生指标必填，多父级可选 | 有序递归条件组。派生文档保存本层新增条件，每层条件组整体以 AND 合并 |
| `formula` | 复合指标 | 有序公式树，至少直接引用两个不同的指标 ID |

公式节点包含 `kind`。指标节点用 `{kind: metric, metric_id}` 绑定 ID。常量节点用 `{kind: number, value}` 保存有限数值的十进制文本。运算节点用 `{kind: binary, operator, left, right}` 保存二元四则运算和左右操作数。公式树最多 128 层。

### 计算口径

| 字段 | 必填 | 规则 |
|---|---|---|
| `calculation.type` | 是 | `row \| aggregate \| window`；决定可用函数表 |
| `calculation.expression.function_id` | 是 | 非空字符串；必须存在于该计算类型的函数表 |
| `calculation.expression.operands` | 是 | 行级函数接受 `{field_id}`、数值常量（如 `{kind: number, value: "1.13"}`）和嵌套行级表达式。聚合和窗口函数只接受 `{field_id}`。数量与去重由语义校验执行，顺序按提交保留 |
| `calculation.window.partition_by` | 否 | 逻辑字段 ID 数组；同一窗口内不得重复 |
| `calculation.window.order_by` | 否 | `{field_id, direction}`；`direction` 为 `ASC \| DESC`；排名与前后行取值函数要求提供 |

`window` 只允许出现在 `calculation.type: window`。行级函数树与 WHERE 条件组各最多 128 层（根节点计为第一层）。

### 筛选条件

| 字段 | 必填 | 规则 |
|---|---|---|
| `where.conjunction` | 是 | `AND \| OR` |
| `where.conditions` | 是 | 至少 1 项；每项是字段条件或另一个非空条件组 |
| `condition.field_id` | 是 | 逻辑字段 ID；必须指向有效字段 |
| `condition.operator` | 是 | `= \| <> \| > \| >= \| < \| <= \| IN \| IS NULL \| IS NOT NULL` |
| `condition.value` | 按运算符 | 标量比较用 `{type: text \| number, literal}`。`IN` 用 `{type: text \| number, literals}`，列表至少一项。`IS NULL` 和 `IS NOT NULL` 省略比较值。文本允许显式空字符串 `""`，其余字符串须包含非空白字符。`number` 字面量须表示有限数值。 |

例如，`operator: IN` 搭配 `value: { type: text, literals: ["待审核", "已通过"] }`，匹配列表中的任一状态。

指标所有对象层级同样拒绝未知属性。函数与计算类型的组合、参数数量与去重、窗口分区/排序、WHERE 字面量与字段引用属于目录级语义校验。

## 条件约束（schema-level，已实现）

1. `status: deprecated` 时，`replaced_by` 与 `deprecation_reason` 均可选；不要求二者之一。
2. `status: active` 或 `status: draft` 时不得出现 `deprecated_at`、`replaced_by` 或 `deprecation_reason`。
3. `status` 缺省时允许携带废弃信息，因为状态未知不等于活跃。
4. 所有对象层级不允许未定义字段。

## 变更记录约束（schema-level，已实现）

1. `operation` 必填。助手提案必须有 `rationale` 和来自工具执行上下文的 `dsh_session_id`，创建和更新还须有 `proposal`。人工记录禁止 `proposal` 和 `dsh_session_id`。
2. 待审提案不含 `review` 与 `apply`。已拒绝的提案保存拒绝决定，不含 `apply`。
3. 待结算或已应用记录保留应用快照。血缘挂载按成员保存快照。批准的助手提案还必须保存 `review`。
4. 创建提案包含完整文档，应用时省略 `apply.before`。联合建档必须标明 `workflow: asset-dependency-import`，包含新字段、指标数组和依赖证据。成员快照与发布目标只属于该工作流。
5. 资产更新、独立指标更新和改名维护使用完整前后像。改名维护还需保存 `workflow: document-maintenance` 和原、目标文件信息。
6. 助手删除四类对象均走 `document-maintenance`，保留源文件信息、非空 `evidence` 和完整 `proposal_base`，不带 `proposal`。批准后 `apply.before` 对应基线，`apply.after` 为空对象。

独立指标创建和更新走指标提案。更新额外保存完整的 `proposal_base`，批准时 `apply.before` 与基线相同，`apply.after` 保存实际发布的完整指标。

独立资产更新提案使用 `proposal_base`，记录 DSH 会话和原始补丁。人工直改记录使用 `workflow: asset-edit`，以 `proposer` 记录操作者。两种更新均采用完整的前后像，保持身份及资产文件路径。

#### 自定义知识目录升级

升级前暂停写入，备份整个知识目录，按[知识契约校验](../../../README.md#知识契约校验)检查目录副本。旧目录中含有 `schema_version` 的文档和快照会被识别为含有未知属性。直接删改历史记录或依赖文档会改变审批依据或依赖指纹。请保留旧目录与原程序以供回退。

领域卡及其提案、快照不再接受 `owner`，变更证据不再接受 `data_owner` 或 `ticket`。如有这类记录，请先在旧实例处理未结算操作，保留原审计记录。校验失败的目录不能直接切换到新版，可在新目录中按现行契约重新建档。使用自定义技能的实例也需检查其中的字段和来源指引。

助手变更缺少 `dsh_session_id`、`query_log` 证据缺少 `query_ref` 或 `query` 时，目录校验失败。仅含旧定位的查询证据不兼容。变更包含实际 SQL 和返回数据，交接目录前请核对数据共享范围。新提案的证据写法见[提案工具](../../semantic-plugin/skills/proposal-tools.md)。

变更记录不接收旧宿主字段 `thread`、`tool_call_id`、`tool_item_index`，也不接收缺基线的资产更新提案和只有 ID 前像的改名。系统不自动重写历史。可按[实例与数据](../../../README.md#实例与数据)为新实例指定空目录。自动审批配置另见[工作台说明](../../../docs/workbench.md#再说明要发布什么)。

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
10. `grain_columns` 和 `partitioning.keys` 中的每个列名必须与本资产的 `columns[].name` 逐字匹配。
11. 同一资产内 `grain_columns` 组不得重复，列填写顺序不影响判定。

指标目录的目录级规则：文件名与 `id` 一致；`id` 与归一化名称唯一；`calculation` 的函数必须属于对应计算类型，参数数量、去重字段、窗口分区/排序与 WHERE 字面量须通过语义校验；行级函数树与 WHERE 条件组各最多 128 层；所有字段引用必须指向有效逻辑字段。

变更记录的文件名必须与 id 一致，目标存在性按操作和状态校验。待审创建通常要求目标不存在，字段及领域卡的专用待审提案在目标变动后仍可保留，由批准操作检查当前目录。已应用的创建和更新要求当前目标或可解释目标缺失的有效后续删除记录。被拒绝的创建和受管更新可以指向不存在的目标。目录校验按目标文档契约检查已应用非删除记录的 `apply.after` 和删除记录的 `apply.before`，并核对删除目标 ID。applying 记录会产生待恢复诊断。

更新提案在所有状态下都要符合当前维度清单，不得修改身份字段。资产更新的批准结果和人工编辑后像须与实际前像有差异。目录只沿已应用的有效维护记录解析改名链。后续有效删除可解释较早记录的目标缺失，同名重建从新的生命周期开始。

字段可以暂时没有引用，资产列绑定的字段必须存在且有效。字段删除的写入保护由变更追踪阶段验证。字段 alias 重复不产生错误。

## 样例

- `examples/valid/orders.table.yaml`：完整订单表，覆盖大多数可选维度。
- `examples/valid/minimal.table.yaml`：只含根级必填字段的最小文档。
- `examples/valid/order_summary.view.yaml`：视图。
- `examples/valid/deprecated_asset.yaml`：带废弃原因的废弃资产。
- `examples/valid/deprecated_with_replacement.table.yaml`：带替代资产的废弃资产。
- `examples/valid/deprecated_without_reason.yaml`：仅声明 deprecated、没有替代资产和原因的废弃资产。
- `examples/valid/uppercase_table_name.table.yaml`：大写物理名允许。
- `examples/valid/unknown_status.table.yaml`：状态未知但已知废弃时间。
- `examples/valid/mixed_column_names.table.yaml` 包含 camelCase、PascalCase、kebab-case、中文以及带空格和半角标点的列名。
- `examples/invalid/*.yaml`：每个只违反一条约束；预期失败关键字见 `expectations.json`。
- `examples/metric/valid/window-ranking.yaml`：窗口排名，覆盖分区与排序。
- `examples/metric/valid/nested-where.yaml`：有序嵌套 WHERE。
- `examples/metric/valid/nested-row.yaml`：嵌套行级表达式。
- [逐行换算示例](examples/metric/valid/row-constants.yaml) 将金额乘以 1.13 再除以 1000。常量沿用公式的十进制字符串写法，不产生字段依赖。
- `examples/metric/invalid/*.yaml`：每个只违反一条指标约束；预期失败关键字见 `expectations.json`。

样例中的引用使用合成 ID。`validate:schema` 检查 ID 形状，`validate:catalog` 在显式目录中检查引用是否指向有效文档。指标正例可以与测试中的逻辑字段和资产组成关联目录。

## 契约演进

- 引入不兼容的格式变更时，需依据已有数据评估目录迁移、审计读取和中断恢复。变更记录使用独立的 `change.schema.json`。
- 新增可选字段属于兼容变更，仍需同步更新本 README、样例、模型清单与校验脚本。
- 任何对维度语义的修订必须先更新 `openspec/changes/**` 中的设计/规格，再改 schema。
