## Why

契约元数据 `packages/semantic-core/schema/model.json` 已定义资产的六个业务分区、每个分区的中英文标题与说明、以及每个字段的标签和说明，领域层也已有 `loadModelManifest` 读取能力。但浏览器端从未使用它：`packages/semantic-fullpage/src/asset-form.tsx:18-24` 另写了一份 `assetLabels`，表单被硬编码成四个分区，与契约分区的定义已经漂移——两份标签在 12 个字段上取值不同。

## What Changes

- 宿主提供只读的契约分区与字段元数据查询入口。
- 资产编辑表单按契约定义的分区渲染，字段标签与说明取自契约元数据。
- 移除前端硬编码的字段标签表，消除与契约元数据的双真源。
- 身份维度在表单中只读，其余分区保持可编辑。

## Capabilities

### New Capabilities

- `asset-schema-metadata`: 宿主向浏览器端提供契约分区、字段标签与字段说明的只读查询。

### Modified Capabilities

- `fullpage-asset-workflow`: 资产编辑表单 SHALL 按契约定义的分区渲染，字段标签与说明 SHALL 取自契约元数据，身份维度只读。

## Impact

涉及语义插件宿主端的只读接口、插件构建的契约资源复制、语义插件与全页两处资产表单。不改动领域契约本身、`model.json` 内容、写入规则与既有写入接口路径。
