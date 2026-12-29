## ADDED Requirements

### Requirement: 维护会话按已发现的目标读取 SQLite

工作台 list_sqlite_databases SHALL 提供带相对路径的短 id，限定本会话或明确的建设交接。get_sqlite_schema、query_sqlite 和委派均按同一正式发现 ID 访问当前授权的稳定快照。页面和答题仍使用正式 ID。

#### Scenario: 单库与多库

- **WHEN** 会话已成功发现单文件来源且无警告，或建设子会话只获准一个库
- **THEN** 可省略 database_id，结果与明确选择该目标一致。目录发现、未发现或不唯一时不得猜选，重名文件按各自短标识区分

#### Scenario: 引用不可用

- **WHEN** 短标识未知、歧义、跨未授权会话、快照变化或来源失效
- **THEN** 拒绝读取，不按路径、顺序或当前唯一库替换。保留发现警告和授权检查

#### Scenario: 使用简写查询作为证据

- **WHEN** 以短标识或省参查询后在同一会话提交 query_log
- **THEN** 核验原入参、正式身份、调用、快照及可见结果，按正式 ID 复核权限和当前快照，保存正式 database_id、原 SQL、行数选项和实际结果。篡改或失效不受理
