## Context

本变更是 [语义工作台视觉与审阅体验改进路线图](../../../docs/workbench-visual-roadmap.md) 五个变更之一。开工前先读该文档的"共享事实"与"变更清单与执行顺序"两节，确认本变更的前置是否已就绪。

`packages/semantic-core/schema/model.json` 是契约的字段模型清单，内容为：

```json
{
  "schema_version": "4.1",
  "groups": [
    {
      "id": "identity",
      "label": "身份",
      "label_en": "Identity",
      "description": "资产如何被稳定地标识与定位。",
      "fields": [
        { "path": "schema_version", "label": "契约版本", "description": "文档遵循的数据资产契约版本，当前固定为 4.1。" },
        { "path": "id", "label": "资产 ID", "description": "稳定标识：database.table_name；database 缺省时等于 table_name。大小写按物理名保留。" }
      ]
    }
  ]
}
```

六个分区与字段数：

| 分区 id | 中文标题 | 英文字段标题 | 字段数 | 字段路径 |
| --- | --- | --- | --- | --- |
| `identity` | 身份 | Identity | 8 | `schema_version` `id` `kind` `table_name` `source_system` `database` `display_name` `tags` |
| `semantic` | 语义 | Semantics | 4 | `description` `domain` `business_process` `usage_notes` |
| `structure` | 结构 | Structure | 13 | `columns` `columns[].field_id` `columns[].metric_id` `columns[].name` `columns[].data_type` `columns[].nullable` `columns[].is_primary_key` `columns[].notes` `grain` `grain_columns` `partitioning` `partitioning.keys` `partitioning.type` |
| `lifecycle` | 生命周期 | Lifecycle | 5 | `status` `refresh_frequency` `deprecated_at` `deprecation_reason` `replaced_by` |
| `lineage` | 血缘 | Lineage | 4 | `upstream` `upstream[].asset_id` `upstream[].locator` `upstream[].note` |
| `quality` | 质量 | Quality | 6 | `known_issues` `known_issues[].description` `known_issues[].severity` `known_issues[].since` `known_issues[].reference` `quality_notes` |

领域层已有 `packages/semantic-core/src/model-manifest.ts`：

```ts
export interface ModelManifestField { path: string; label: string; description: string }
export interface ModelManifestGroup { id: string; label: string; label_en: string; description: string; fields: ModelManifestField[] }
export interface ModelManifest { schema_version: string; groups: ModelManifestGroup[] }
export function parseModelManifest(value: unknown): ModelManifest
export function loadModelManifest(path: string): ModelManifest
```

浏览器端当前完全没用它：

- `packages/semantic-fullpage/src/asset-form.tsx:18-24` 硬编码 `assetLabels`，24 个条目。
- `packages/semantic-fullpage/src/asset-form.tsx:141-186` 硬编码四个 `<fieldset>`：业务语义、数据结构、生命周期、上游与质量。
- 两份标签已经在 12 个字段上取值不同：

  | 字段路径 | 前端硬编码 | 契约元数据 |
  | --- | --- | --- |
  | `source_system` | 来源系统 | 源系统 |
  | `table_name` | 对象名称 | 表名 |
  | `display_name` | 展示名称 | 展示名 |
  | `description` | 业务说明 | 描述 |
  | `business_process` | 业务过程 | 业务流程 |
  | `grain` | 数据粒度 | 粒度 |
  | `grain_columns` | 粒度列组 | 粒度列组合 |
  | `status` | 生命周期 | 状态 |
  | `deprecated_at` | 废弃日期 | 废弃时间 |
  | `upstream` | 上游 | 上游资产 |
  | `columns` | 列 | 字段列表 |
  | `domain` | 业务域 | 业务域（一致） |

路径语义有两套，需要一个匹配器：

- 契约元数据用模板路径：`columns[].field_id` 表示数组元素的属性，`partitioning.keys` 表示嵌套对象属性，`.` 分隔层级。
- 表单实例路径用 JSON Pointer 风格：`/columns/0/field_id`、`/partitioning/keys`、`/tags/0`，由 `data-field-path` 属性承载，也是现有错误定位（`asset-form.tsx:223-231`）的依据。

参照实现是 Myceloom 的 `web/src/lib/model-fields.ts`（`sectionForPath`、`sectionForRoot`）与 `web/src/lib/model-sections.ts`（`ModelSections`），其分区导航同样由 `GET /api/model` 的 `groups` 派生。

## Goals / Non-Goals

**Goals:**

- 资产表单的分区、字段标签与字段说明只有一个来源，即契约元数据。
- 表单分区与契约分区一一对应，字段集合与契约一致。
- 身份维度在表单中只读，其余维度保持现有可编辑能力与保存语义。
- 元数据不可用时表单仍可使用，不阻断编辑。

**Non-Goals:**

- 不修改 `packages/semantic-core/schema/model.json` 的内容，也不新增字段。
- 不改动表单的保存语义：仍按整维度替换提交，仍以完整快照做基线与冲突判定。
- 不实现 Myceloom 的字段库选择器、指标选择器与批量导入，那些依赖 DSH 领域层尚未暴露的接口。
- 不实现 Myceloom 的域级资产编辑，域管理由后续独立变更交付。

## Decisions

1. **契约元数据通过宿主只读接口提供，不打进客户端 bundle。**

   理由：宿主已经在 `packages/semantic-plugin/src/host.ts:171` 解析出 `schemaDir`，并已注册五个同族只读接口。新增一个同族接口与既有模式一致，且不引入新的构建期耦合。

   备选：构建期把 `model.json` 内联进客户端 bundle。排除——插件客户端构建在浏览器侧执行 JSON 内联需要处理 ESM 的 JSON 导入属性，而根 `tsconfig.json` 使用 `module: NodeNext` 且未开 `resolveJsonModule`，会引入与本变更无关的构建改动；改用接口只需一行路由注册。

   接口路径沿用同族命名：`api/semantic-workbench.model`，在 `packages/semantic-plugin/src/review-api.ts` 导出常量 `modelPath`。

2. **构建时把 `model.json` 复制到插件的 `lib/schema/` 目录。**

   现有 `packages/semantic-plugin/build.mjs` 只复制 `*.schema.json`，`model.json` 不匹配该后缀，需要单独复制一项。

   安全性已核实：`packages/semantic-core/src/validation/load-schema.ts:72-92` 按固定文件名列表读取六个契约文件，不扫描目录，新增 `model.json` 不会被 `loadSchemaBundle` 拾取。宿主用 `loadModelManifest(join(schemaDir, 'model.json'))` 读取。

3. **表单按契约的六个分区渲染，身份分区只读。**

   契约元数据里 `identity` 分区包含只读字段（`schema_version`、`id`、`kind`、`table_name`、`source_system`、`database`）与可编辑字段（`display_name`、`tags`）。现有表单按设计决策"身份维度只读"未提供这些字段的编辑入口，因此身份分区整体呈现为只读摘要，其中 `display_name` 与 `tags` 移入可编辑的语义侧。

   理由：`display_name`（展示名）是面向人的名称，不是身份标识；`tags` 是可变的标注。Myceloom 的 `IdentitySection` 同样把 `display_name` 与 `tags` 放在身份分区且可编辑，把派生的资产 ID 锁为只读。DSH 现有表单也把 `display_name` 放在业务语义分区、把身份类字段全部排除，两者一致。

   其余五个分区按契约字段集合渲染，编辑能力与现有表单一一对应：

   | 分区 | 字段 | 编辑形态 |
   | --- | --- | --- |
   | 语义 | `description` | 多行文本 |
   | | `domain` | 单行文本 |
   | | `business_process` | 单行文本 |
   | | `usage_notes` | 可增删的多行文本列表 |
   | 结构 | `columns` | 可增删的列卡片，含绑定类型、字段或指标 ID、列名、数据类型、可空、主键、说明 |
   | | `grain` | 单行文本 |
   | | `grain_columns` | 嵌套的粒度列组 |
   | | `partitioning` | 开关加类型与分区键 |
   | 生命周期 | `status` | 枚举 |
   | | `refresh_frequency` | 枚举 |
   | | `deprecated_at` | 日期 |
   | | `deprecation_reason` | 多行文本 |
   | | `replaced_by` | 单行文本 |
   | 血缘 | `upstream` | 可增删的条目，每条在资产 ID 与物理位置之间二选一 |
   | 质量 | `known_issues` | 可增删的条目，含描述、严重程度、发现日期与参考位置 |
   | | `quality_notes` | 多行文本 |

   这与现有 `asset-form.tsx:136-188` 的 `AssetFields` 覆盖范围一致，只调整了分组归属与标签来源。

4. **引入路径匹配器把契约字段模板映射到表单实例路径。**

   匹配规则：

   - 把契约模板路径按 `.` 拆成段，段尾的 `[]` 表示该段是数组。
   - 把表单实例路径按 `/` 拆成段，去掉空段，数字段视为数组下标。
   - 契约模板转成正则：`columns[].field_id` 转成 `columns/\d+/field_id`，`partitioning.keys` 转成 `partitioning/keys`。
   - 查找顺序与 Myceloom 的 `anchorPathCandidates` 一致：先试完整路径，再逐级去掉末段直到根，命中第一个存在契约字段的候选。
   - 契约字段是数组元素时，其 `[]` 段可匹配任意下标；契约字段是普通对象属性时，段名必须逐字相等。
   - `tags` 与 `usage_notes` 这类"契约里是数组、但契约未展开元素字段"的路径，元素级路径回退到数组级字段。

   匹配器的产物有两个用途：把契约字段的标签与说明挂到对应的表单控件上；把诊断路径映射到所属分区，供分区级错误计数使用。

   现有错误定位（`asset-form.tsx:223-231`）用 `CSS.escape` 在 `data-field-path` 上做逐级回退查找，与该匹配器语义相近但方向相反。两者合并为一个模块，避免同一路径有两套解释。

5. **元数据作为表单的加载前置条件，但失败时降级而非阻断。**

   表单在资产详情已加载后渲染，元数据是一个静态文档。渲染前若元数据未就绪，显示加载状态；读取失败时回退到当前硬编码的四个分区与现有标签，并记录失败原因。

   理由：元数据是契约的镜像，读取失败说明部署的契约资源不完整，此时应让用户仍能编辑资产，而不是因为一个只读的展示元数据阻断直改主路径。

   降级路径的存在也意味着前端硬编码标签在过渡期仍需保留，删除硬编码是本变更的收尾动作，在降级路径改用契约元数据或明确移除降级后进行。

6. **元数据接口只读，不接受写入。**

   接口只返回 `model.json` 的解析结果，不接受任何请求体，不引入新的写入路径。与既有五个接口一样经 DSH 所有者认证的 Connection 暴露。

## Risks / Trade-offs

- **[表单分区重排影响既有操作习惯]** → 保存语义不变（整维度替换、完整快照基线），只是分区归属与标签变化；浏览器回归覆盖保存、冲突与定位三条路径。
- **[契约元数据与表单字段集不一致时出现无契约字段的控件]** → 实现时以契约字段清单为准逐项核对，现有表单中契约未列出的控件需移除或补齐契约定义；本变更不修改契约，遇到契约缺失时按移除处理并在验收记录中说明。
- **[路径匹配器在数组嵌套下出错]** → 匹配器是纯函数，用契约字段清单里的 40 个路径与表单实例路径做对照表测试，覆盖数组元素、嵌套对象和数组内对象三种形态。
- **[降级路径长期保留导致硬编码标签回流]** → 降级路径标注为过渡用途，验收记录中列出待清理项；契约元数据读取失败本身属于部署异常，应在运行期暴露而不是静默。

## Migration Plan

1. 先加只读接口与构建复制，在浏览器中核对返回内容与 `model.json` 一致。
2. 再引入路径匹配器与对应测试。
3. 然后改写表单按六分区渲染，先在受控字段上验证标签与说明的挂载。
4. 最后移除硬编码标签表并收紧降级路径。

回滚只需把表单切回原有分区与标签，无数据迁移、无接口变更。
