## Why

工作台需要直接核对实体数据库的结构和样例数据，为知识发现和后续独立评测流程提供可复用的 SQLite 读取能力。

## What Changes

- 工作台增加「数据源」，配置一个 SQLite 文件或目录，自动发现目录树中的 SQLite 文件并选择目标数据库。
- 从同一个 DSH 实例在页面或原生会话读取表、视图、列和键关系，并执行单条只读查询。
- 保存配置并在重启后读取。数据库、日志和临时文件的写入均由读取边界阻止。

## Capabilities

### New Capabilities

- `sqlite-data-source`: 配置、发现、选择和只读访问本地 SQLite 数据源。

### Modified Capabilities

无。

## Impact

影响领域读取服务、DSH 宿主接口及工具、全页工作台、Node.js 运行要求和合成验收。BIRD 可用于外部只读抽查，跑分器另行交付。
