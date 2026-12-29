## MODIFIED Requirements

### Requirement: 工作台查询证据使用稳定引用

变更中的 query_log SHALL 使用有效 query_ref，并由程序在正式受理时从已核验的会话回执填入 query。query 保存 database_id、原始 sql、提供时的 max_rows，以及该次 query_sqlite 返回给助手的全部结果字段，query_ref 仅在证据顶层保存。其他来源不得携带 query 或 query_ref。

#### Scenario: 伪造或缺失证据

- **WHEN** 提交方为 query_log 自填 query 或 locator、缺少有效引用，或落盘记录只有引用和旧定位、矩阵行数或列宽与回执声明不符
- **THEN** 拒绝并定位相应证据，不猜测、迁移或重跑 SQL

#### Scenario: 复核实际回执

- **WHEN** 审阅普通变更或联合包的查询证据，包括简单 COUNT、复杂聚合、明细和空结果
- **THEN** 无需原会话即可查看实际 SQL、来源、快照、行数、截断状态和原样的 pairs 或 columns/rows。保留重复列名、顺序和单元格类型。助手解释独立保存在 detail，不生成 COUNT 摘录

#### Scenario: 截断

- **WHEN** SQL 自带 LIMIT 或工具按行数、字节数截断
- **THEN** 只保存返回给助手的内容，保留原始截断状态及存在的原因，不二次截断或补取数据，不从 truncated=false 推断无 SQL LIMIT
