---
name: 数据探查
description: 用户问 SQLite 表或视图的含义、行粒度、主外键、关联、空值、分布或字段复用时，先核对当前实例真实结构与数据。
---
## 从来源到行粒度

1. 用 list_sqlite_databases 看配置、warning、相对路径和 ID。用返回的 database_id 调 get_sqlite_schema，核对表或视图、列的真实拼写、类型、主键顺序和外键映射。同时用 search_knowledge 找同名资产，以 get_knowledge 核对来源和映射。同名库表按路径和业务线索排除；仍有多个时列出候选请求澄清，不合并。视图缺少约束或依赖解析失败时说明局限。
2. 用 query_sqlite 做小结果的只读聚合。标识符用双引号并将内部双引号写成两个。先看 COUNT(*)、COUNT(列)、COUNT(DISTINCT 列)，前两者之差是 NULL 数。按状态分组计数，关注空串、异常值和头部占比。关联前检查双方键重复、孤儿与连接后行数膨胀。
3. 例如设备号重复，检查观测日的空值，再对全表执行 SELECT COUNT(*) FROM (SELECT "device_id","day" FROM "daily_readings" GROUP BY "device_id","day" HAVING COUNT(*) > 1)。非空表、两列均无 NULL、重复组为零支持当前快照一行一台设备一天的读数。分别检验单列，避免把多余列当必要键。声明主键是结构证据，快照唯一不能保证未来唯一。前十行设备号不同不能证明设备粒度。观测最小值不等于规定起点，组合唯一不代表各列唯一。
4. returned_rows 是实际返回行数。truncated 为真时核对 truncation_reason 的 row_limit 或 byte_limit，零行也可能是首行超限。改用聚合或缩窄列。显式 LIMIT 或过滤即使未截断也只覆盖所选范围。空表只报告声明，超时缩小查询并标明范围，未配置、不可用、部分发现或持续失败时保留未知。

完成时给出来源、约束、查询范围与数字、候选粒度和反证、未决问题。涉及复用继续字段建模，仅分析时不提交。
