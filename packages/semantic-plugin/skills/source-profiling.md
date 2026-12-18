---
name: 数据探查
description: 核对 SQLite 声明、粒度、空值、分布和关联，按需合并只读查询，区分快照和业务结论。
---
## 从来源到行粒度

先看已有证据。库表、快照和查询范围相同且结果仍有效就复用，不逐轮、逐列重查。来源、版本或条件变化只重核受影响的部分。物理声明看结构，数据规律查快照，只有业务方能回答的问题停止扩查。

用 list_sqlite_databases 核对配置、warning 和相对路径。多库同名且不能定位时先澄清。单表调用 get_sqlite_schema 如 `{"database_id":"发现返回的 id","table":"daily_readings"}`，表或视图原名区分大小写。发现表名或盘点整库时省略 table，一次取全库结构并复用。结果不全只补查所需缺项。

核对列名与声明类型，按 primaryKeyPosition 排完整主键，按 foreignKeys 逐组对齐列。普通表的空列表表示本表未声明外键，业务关联仍未知。视图解析失败时说明局限。用 search_knowledge 找同名资产，get_knowledge 读来源与绑定。

单表探查只查目标表，主外键核对到声明为止。仅当问题需要验证关联或跨表复用时，才检查相关表的键重复、孤儿和连接膨胀，按字段建模核对业务含义。值匹配不能证明外键、实体同一或加工血缘，非唯一列不能充当被引用的唯一键。

发现影响使用的差异时，先查哪些记录受影响。例如比较两列时分开统计单侧缺失和双方都有值但不同的记录，多个异常计数先查重叠。仅凭差异不能断言原因。已有明确关联和映射规则时，可在获准范围对照处理前后的漏行、键冲突和连接行数，说明验证范围和剩余风险。缺少规则时不为提高匹配率试凑转换。

写入依赖数据观察时，预检前用 query_sqlite 核实，尽量合并同范围统计。例如下列两次查询即可核实设备日读数的组合键和状态分布。计数与重复组用相同的行范围。按真实表列名替换，标识符内的双引号写成两个。

```sql
SELECT count(*) AS n,
  count(*)-count("device_id") AS id_nulls, count(DISTINCT "device_id") AS ids,
  count(*)-count("day") AS day_nulls, count(DISTINCT "day") AS days,
  count(*)-count("state") AS state_nulls, count(DISTINCT "state") AS states,
  (SELECT count(*) FROM (SELECT 1 FROM "daily_readings"
    GROUP BY "device_id","day" HAVING count(*)>1)) AS duplicate_groups
FROM "daily_readings"
```

COUNT(DISTINCT 列) 排除 NULL，空串参与计数。非空表、键列均无 NULL、重复组为零才支持当前快照组合唯一。用已有计数判断单列是否已唯一，必要时检验更小组合。勿拼接键、把快照规律当长期约束或把观测最小值当规定起点。

```sql
SELECT "state", count(*) AS n FROM "daily_readings" GROUP BY "state" ORDER BY n DESC
```

returned_rows 只计回执行数。truncated 为真时看 truncation_reason，row_limit 或 byte_limit 都可能漏组，首行超字节上限可返回零行。改查小结果聚合。即使未截断，过滤或 LIMIT 也只证明选定范围。空表只报声明和零行。超时先减列，缩小行域要注明范围。未配置、部分发现或持续失败时保留未知。

说明证据覆盖范围和局限。保留前导零，按原值计数。同一实体可能多码，同一码也可能跨来源复用。没有业务映射规则时，连实体数上下界也无法确定。重复出现同一文本也不能认定为同一实体。只报不同文本键数和缺少的规则就停止，不尝试去零、数值转换或匹配旁表，不推测定宽。少量状态只报分布，缺完整码表或封闭约束用 text，不据此填 enum_values。仅分析不提交。
