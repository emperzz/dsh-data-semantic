# sqlite-data-source Specification

## Purpose

在语义工作台配置本地 SQLite 快照，并通过页面和 DSH 原生会话发现数据库、查看结构及执行只读查询。

## Requirements

### Requirement: SQLite source configuration and discovery

The workbench SHALL let the operator save one local SQLite file or one directory per DSH home. Both workbench and session reads SHALL address current configured databases by discovery IDs.

#### Scenario: Configure a file or recursively discover a directory

- **WHEN** the operator saves an existing SQLite file or an existing directory and reloads or restarts DSH
- **THEN** the saved source is visible and discovery lists the file or SQLite files throughout the directory by their relative paths, including files without a SQLite extension
- **AND** ordinary files with SQLite-like extensions and directory links are excluded, and same-named databases in different directories remain separately selectable

#### Scenario: Reject an unconfigured database

- **WHEN** a caller supplies an arbitrary path, traversal, a linked target, or an ID from a different source configuration
- **THEN** metadata and query operations reject the target before opening it with SQLite

### Requirement: Exact SQLite metadata and bounded results

The registered DSH interfaces SHALL expose ordinary tables and views, SQLite-declared columns and primary and foreign keys, and single-statement read-only results.

#### Scenario: Inspect a database and query its real identifiers

- **WHEN** a caller selects a discovered database with mixed-case or quoted identifiers, a view, and composite keys
- **THEN** metadata preserves the declared spellings, column types and primary key positions, view columns, and foreign key order and references
- **AND** a valid SELECT, CTE, or VALUES query returns ordered columns and rows without losing duplicate result column names or exact 64-bit integers

#### Scenario: A view has an unresolved dependency

- **WHEN** a configured database contains a view whose columns SQLite cannot resolve
- **THEN** the schema lists that view with its diagnostic and still exposes metadata for the other relations

#### Scenario: Display an empty, failed, or limited result

- **WHEN** a query returns zero rows, fails, or reaches its result limit
- **THEN** the page distinguishes those outcomes and allows the operator to edit and rerun the query

### Requirement: Sources remain read-only

The SQLite service SHALL enforce filesystem-safe read-only connections and authorize SQL operations at SQLite's execution boundary. Source access SHALL use stable snapshots, and read requests SHALL be time-bounded.

#### Scenario: Accept reads and refuse writes and external files

- **WHEN** a caller submits data or schema mutations, attachment, a writable PRAGMA, extension loading, a file-producing operation, or multiple statements
- **THEN** the service refuses the request, the selected database remains byte-identical, and no source sidecars or output files are created by the service

#### Scenario: Do not open a snapshot that requires journal recovery

- **WHEN** the selected database has a nonempty WAL or rollback journal
- **THEN** metadata and query requests refuse it with a snapshot diagnostic and leave the existing files unchanged

### Requirement: SQLite query preview metadata

每个成功的 SQLite 查询预览 SHALL 在有序列名和行之外返回整数 `returned_rows` 和布尔值 `truncated`。`returned_rows` MUST 等于实际返回的行数。`truncation_reason` SHALL 仅在 `truncated` 为 `true` 时出现，值为 `row_limit` 或 `byte_limit`。

#### Scenario: Complete result including a genuinely empty result

- **WHEN** 所有结果行都能返回，包括零行或恰好达到行数上限的结果
- **THEN** 预览返回实际行数和 `truncated: false`，并省略 `truncation_reason`

#### Scenario: Preview stops at the row limit

- **WHEN** 查询还有结果行且预览已经达到行数上限
- **THEN** 预览返回已收集的行、实际返回行数、`truncated: true` 和 `truncation_reason: "row_limit"`

#### Scenario: A row would exceed the byte limit

- **WHEN** 预览尚未达到行数上限，但下一行会使结果超过体积上限
- **THEN** 预览返回已收集的行、实际返回行数、`truncated: true` 和 `truncation_reason: "byte_limit"`，即使第一行就超过上限

### Requirement: 工作台会话按需读取单表结构

工作台维护会话与 A/B/C 答题会话的 `get_sqlite_schema` SHALL 接受可选字符串 `table`，指定时仅返回当前发现 ID 下同名普通表或视图的结构。读取遵循当前来源授权、只读、超时与取消规则。各场景的业务文档均通过各自获准的文档入口阅读。

#### Scenario: 核对指定普通表或视图

- **WHEN** 会话提供发现 ID 以及完整的表或视图原名，含大小写、空格或引号
- **THEN** relations 仅含该项，列、类型、主外键顺序、指向和视图诊断与全库读取中的对应项一致。不会顺带展开引用表或其他同名列所在表
- **AND** 省略 table 时仍按原顺序返回该库全部普通表与视图

#### Scenario: 未命中或来源失效

- **WHEN** table 没有精确匹配或数据库 ID 已失效
- **THEN** 未命中时明确提示核对原名或省略 table 发现名称，不静默放宽读取。失效 ID 仍按原来源边界拒绝

### Requirement: 工作台查询提供可验证引用

工作台 query_sqlite SHALL 在成功结果返回 query_ref 和不含绝对路径的快照标记，绑定本次执行会话、调用、查询参数、来源与返回结果。保留原行列、截断、权限、取消和只读边界。BIRD 共用工具与页面查询协议不变。

#### Scenario: 同一来源重复查询

- **WHEN** 同一会话不同调用成功查询相同 SQL，或来源在同一路径刷新
- **THEN** 每次可独立定位，能区分不同快照。失败不产生可用引用，不将发现 ID 视作版本，不以新结果替代历史结果

### Requirement: Windows SQLite 后台子进程

SQLite 读取与评分子进程在 Windows 上 SHALL 隐藏控制台窗口，继续独立执行并可在超时时被终止。

#### Scenario: 从后台宿主读取

- **WHEN** Windows 后台宿主启动 SQLite 子进程
- **THEN** 它通过 IPC 返回结果，运行期间不弹出终端窗口

### Requirement: 工作台查询短引用与回执核验

工作台成功的 query_sqlite SHALL 给出带校验位的定长数字短引用，原生 DSH 结果另存按执行会话、调用、参数、快照和可见结果计算的完整核验摘要。模型只需复制短引用。不得改变页面或答题工具的查询协议。

#### Scenario: 复制引用时出现一处错误

- **WHEN** 引用少一位、改动任一位或交换两个相邻的不同数字
- **THEN** 不能匹配另一合法查询。相同 SQL 的不同调用仍各自定位，不能按顺序猜测、自动更正或使用最近结果
