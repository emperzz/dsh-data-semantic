## Why

第二阶段固定任务每轮带入 9,762 个声明 token，预检及五个提交入口占 6,075 个。50 次调用中完整读取和契约合计占回执约 64%，同一数据库还需反复传入带来源前缀的发现 ID。

## What Changes

- **BREAKING** 维护工具列库返回可直接传入 database_id 的短标识，支持确定的单库省参。按正式身份执行、交接授权并回填查询证据。
- **BREAKING** 发现工具精简文字摘要、盘点和依赖中的重复定位信息，契约概要聚焦建模，保留示例、路径和完整视图。
- 提案参数复用说明，压缩重复回执和技能指引，保留原值、授权和发布核验。用离线同任务验证开销与结果。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `sqlite-data-source` 维护工具发现与证据绑定。
- `semantic-workbench` 受控建设批次的数据库交接。
- `assistant-knowledge-discovery` 模型可见声明、契约与紧凑回执。

## Impact

涉及工作台插件、建设委派、知识契约摘要、默认技能及测试。页面 SQLite 接口、答题协议、存储与审批策略不变。无需旧协议适配、迁移或失败草稿。
