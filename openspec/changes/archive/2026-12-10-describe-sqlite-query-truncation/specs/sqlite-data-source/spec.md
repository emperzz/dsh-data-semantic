## ADDED Requirements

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
