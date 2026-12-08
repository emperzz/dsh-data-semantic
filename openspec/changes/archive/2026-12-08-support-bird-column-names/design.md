## Context

对 BIRD `dev_20240627` 的 11 个 SQLite 数据库读取表元数据，与 `dev_tables.json` 的原始列名逐表核对。两处一致，共 75 张表、798 列。当前契约拒绝 `california_schools.frpm` 的 5 列，其中 4 列含百分号，1 列含斜杠。

## Goals / Non-Goals

支持已核对数据源中的物理列名，沿用资产 4.1 契约及已有引用方式。

## Decisions

- 在 `ColumnName` 的允许字符中加入半角 `%` 和 `/`，让资产列、粒度、分区和列级更新共用规则。保留物理列原名作为匹配依据。

## Alternatives considered

- 在 SQLite 元数据读取时替换标点会改变原名，目录和后续查询会失去准确的列标识。
- 开放全部标点会扩大其他输入的接受范围。读到的物理列名只需要增加这两个字符。

## Risks / Trade-offs

列级更新依赖精确匹配。通过实际审批路径核对含标点的列名和结算快照。
