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

工作台 query_sqlite SHALL 在成功结果返回 query_ref 和不含绝对路径的快照标记，绑定本次执行会话、调用、查询参数、来源与返回结果。保留原行列、截断、权限、取消和只读边界。评测共用工具与页面查询协议不变。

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

### Requirement: 工作台单行查询按列配对展示

工作台会话的 `query_sqlite` SHALL 在预览完整、恰好一行且有多个结果列时，按原顺序将列名和值就近展示为 `pairs` 二元组数组。不得按列数设置宽度门槛、重复展示整份结果或执行额外查询。保留原有行数、截断、快照与引用，遵循已有大小、授权、取消和只读限制。

#### Scenario: 一行中含重名、空值和不同类型

- **WHEN** 单行多列查询可完整配对展示，含相同别名或无别名表达式
- **THEN** 每一项为原列名和原类型的可见值，按列位置保留重名、空字符串、null、数值、文本和带类型的整数、实数与二进制值，不同时输出 columns 和 rows
- **AND** 返回原 query_ref、snapshot_id、returned_rows 和 truncated，核验摘要不进入模型文本

#### Scenario: 无需配对或超过预算

- **WHEN** 仅一列、零行、多行、按行数或字节截断，或配对后的整段文本超过 SQLite 预览字节预算或工作台的配对展示预算
- **THEN** 使用原有 columns 和 rows，保留全部已返回内容及原有截断标记与原因
- **AND** 锁定宿主默认配置下，原本可在会话中完整显示的长文本回执不会因配对额外开销被宿主省略
- **AND** 页面与评测答题对相同的单行多列查询也始终沿用原协议

#### Scenario: 以工作台统计回执提交证据

- **WHEN** 当前会话以 query_log 引用先前完整的配对回执或原格式回执
- **THEN** 按有序列和值核实同一原生调用的原摘要、短引用、来源、快照、权限和可见范围，保留实际返回的 pairs 或 columns/rows 表示，不保存内部核验摘要
- **AND** 混合两种表示、二元组畸形、列值变化、顺序错位、元数据不符、回执不完整或引用冲突均不能建立证据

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
