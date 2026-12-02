
## Why

资产表单手写分区和标签，与资产契约已产生漂移。审阅和后续对象工具也需要一致的字段路径解释。

## What Changes

- 资产表单从随 bundle 发布的契约元数据取得分区、标签和说明。
- 统一 JSON Pointer 实例路径与契约路径的映射，复供审阅比较和诊断使用。
- 按实际是否属于不可改的资产身份字段，提供只读或可编辑控件。

## Capabilities

### New Capabilities

- `asset-schema-metadata` 规定客户端元数据来源及字段路径解释。

### Modified Capabilities

- `fullpage-asset-workflow` 补充资产表单的契约分区及定位规则。

## Impact

全页构建、资产表单及字段定位。目录写入继续走现有资产编辑接口。
