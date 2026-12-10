## Why

本地 BIRD 十题评测中，九条回复在 JSON 前带有说明，三条还缺少对提交 SQL 的原样成功试查。让模型通过工具提交已验证的查询，可以减少自由文本格式和重复抄写参数造成的失分。

## What Changes

- 新增 BIRD 答题工具 `submit_answer`，接受成功试查的引用或显式弃答。
- 更新固定提示词，说明如何用 `list_sqlite_databases` 发现候选库、用 `get_sqlite_schema` 查看结构、用 `query_sqlite` 试查并提交引用。
- 为新协议和答题镜像升版本，旧批次继续使用所绑定的协议和镜像。

## Capabilities

### New Capabilities

### Modified Capabilities

- `bird-offline-evaluation` 调整受限答题的工具范围、提交方式与证据核对。

## Impact

涉及受限 DSH 插件、模型请求网关、提交捕获、批次运行、答题镜像和验收测试。预测和离线评分继续使用既有 SQL 提交结构。
