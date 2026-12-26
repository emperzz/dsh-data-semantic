## ADDED Requirements

### Requirement: 按原文保存和引用物理列名

资产列、粒度列、分区键和列级变更 SHALL 共享 `ColumnName`，按资产内唯一的物理原名逐字匹配。允许原名中的空格、Unicode 字符和标点，包括半角圆括号、百分号、斜杠、井号、货币符号、方括号和引号。MUST NOT 改变库表身份、展示名和逻辑字段的契约。

#### Scenario: 从声明到绑定使用

- **WHEN** 声明包括 `#_Records`、`_Records`、`Net "USD"`、`Free Meal Count (K-12)`、`Charter School (Y/N)` 或 `Percent (%) Eligible Free (K-12)` 等列，预检建档并批准
- **THEN** 落盘、重读、检索绑定和展开路径保留原文和对应 ID，按原名引用可查询源列，定向修改只影响精确目标，前后像保留所有名称

#### Scenario: 重名、错引和检索碰撞

- **WHEN** 同表原名重复，或新建、更新后粒度列或分区键与任一本表列都不完全相同
- **THEN** 目录和提案预检按具体位置报错。检索时相似或归一后相同的名称不能用于替换原文、合并列或代替补丁目标

#### Scenario: 限定名和不能表示的字符

- **WHEN** 名称为空、全为空白、含半角点号、C0 或 C1 控制字符、DEL、Unicode 行或段分隔符或孤立代理码元
- **THEN** 契约拒绝并定位到输入处。含点原名和 `table.column` 均不拆解、转义或自动改名

## REMOVED Requirements

### Requirement: 物理列名可包含半角圆括号

**Reason**: 并入按原文保存和引用物理列名，保留原有正反例。
**Migration**: 沿用现有文档形状。

### Requirement: 物理列名可包含半角百分号和斜杠

**Reason**: 并入按原文保存和引用物理列名，保留既有支持。
**Migration**: 沿用同一列名和列引用。
