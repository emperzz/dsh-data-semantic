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
