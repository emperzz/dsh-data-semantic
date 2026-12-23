---
name: 数据探查
description: 核对 SQLite 声明、粒度、空值、分布和关联，按需合并只读查询，区分快照和业务结论。
---
## 从来源到行粒度

先看已有证据。库表、快照和查询范围相同且结果仍有效就复用，不逐轮、逐列重查。来源、版本或条件变化只重核受影响的部分。物理声明看结构，数据规律查快照，只有业务方能回答的问题停止扩查。

用 list_sqlite_databases 核对配置、warning 和相对路径。多库同名且不能定位时先澄清。单表调用 get_sqlite_schema 如 `{"database_id":"发现返回的 id","table":"daily_readings"}`，表或视图原名区分大小写。发现表名或盘点整库时省略 table，一次取全库结构并复用。结果不全只补查所需缺项。

核对列名与声明类型，按 primaryKeyPosition 排完整主键，按 foreignKeys 逐组对齐列。普通表的空列表表示本表未声明外键，业务关联仍未知。视图解析失败时说明局限。用 search_knowledge 找同名资产，get_knowledge 读来源与绑定。

## 哪种结果会推翻结论？

只为影响使用且尚缺依据的判断补查 query_sqlite，涉及写入就在预检或直接提交前查。按目标粒度和适用条件选下列检查，优先合并能共用一次扫描的统计。一个反例足以推翻相应断言。确认无反例时要有适用行、覆盖完整，且只说明当前快照。

| 要用的结论 | 直接检查什么 |
| --- | --- |
| 满足 A 就满足 B | 在 A 成立的行中分别查 B 不成立和 B 未知。等价还要反向查。分别统计 A 和 B 无法回答两者是否同时成立 |
| 两组互斥、覆盖全部或成员相同 | 互斥查交集，覆盖从目标全集查两组都未命中的对象，相同查双向差集。按业务键比较，重复次数有意义时逐键核对次数，未知另列 |
| 组合唯一、两列一一对应 | 按完整组合分组查重复与缺值。一一对应要分别按两侧分组，查同一值是否对应多个不同值 |
| 两个数值满足某关系 | 对齐单位、分母和粒度，分别统计可比较、违反关系及不可比较的记录。分组相加前查重叠 |
| 列必填或编码有固定含义 | 分查结构声明、业务依据和快照例外。当前无缺值不能证明必填，分布或共现不能确定含义 |

## 需要比较关联结果时

- 单表只查目标，主外键核对到声明为止。需要关联或跨表复用才查相关表。对每个目标分别核对来源、粒度、筛选和分母。
- 查漏配时，表大或关联键索引未知，优先用 `LEFT JOIN`，避免相关 `NOT EXISTS` 逐行扫描目标表。例如按等值关联统计有键但未匹配的源行，用 `SELECT count(*) FROM a LEFT JOIN b ON b.k = a.k WHERE a.k IS NOT NULL AND b.k IS NULL`。源键缺失另计。用 `NOT IN` 前先确认两侧 NULL 不影响判断。
- 只查是否存在匹配时，可先按完整关联键去重目标表。另用原表检查目标键重复和连接膨胀。内连接行数与源表相同也可能既漏行又重复。
- 区分未匹配、匹配后仅一侧缺值、两侧都缺、都有值但不同。核对是否匹配看目标行是否存在，比较取值不能只用 `<>`。
- 统计受影响范围，先按原粒度标出哪些记录会丢失、重复或改变取值，再取并集去重。即使差异可能合理，也计入会改变结果的记录。是否违规、为何不同另需依据。多个匹配路径同样先查重叠，无法去重就分报。
- 有明确关联和映射规则才比较处理前后的漏行、键冲突和行数，不试凑转换。值匹配不能证明外键、实体同一或加工血缘，非唯一列不能充当被引用的唯一键。

## 合并同范围统计

保留每次成功回执的 query_ref，提交 query_log 时按 semantic-proposal-tools 使用。按需选列，同范围总数、非空数、去重数优先合并为一条 `SELECT COUNT(*), COUNT(units), COUNT(DISTINCT job_id) FROM jobs`。总数减列非空数得到 NULL 数，空串另计。仅在需要时另查分布。使用简单 ASCII 标识符（可加双引号）时，程序可按位置自动保留同表至多八个此类计数。含中文、筛选、分组或复杂表达式时按实际问题查询，证据仍可定位，另说明结论与限制。不要为自动摘录多查一遍。

例如核实设备日读数的组合键与状态分布。按真实表列名替换，标识符内的双引号写成两个。计数和重复组使用相同行范围。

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

returned_rows 只计回执行数。truncated 为真时看 truncation_reason，row_limit 或 byte_limit 都可能漏组，首行超字节上限可返回零行。改查小结果聚合。即使未截断，过滤或 LIMIT 也只证明选定范围，高频组合不能代表完整值域。空表只报声明和零行。

查询超时后，先看已有结果还缺哪项证据，再按 SQL 结构和已知表规模调整。相关子查询反复扫表时改用连接或集合运算，多个独立统计放在一起超时就拆开，只补缺项。复用同类检查已成功的写法，避免把超时的子查询原样重试或并入另一条 SQL。按需减列或缩小范围，注明对结论的影响。未配置、部分发现或仍无法核实的部分保留未知。

例如检验“周一的记录状态均为 on”。即使周一记录数与全表 on 的记录数相同，也要在周一的行内查反例和未知。这里假定仅 NULL 表示未知。

```sql
SELECT count(*) AS applicable,
  count(*) FILTER (WHERE "state" <> 'on') AS violations,
  count(*) FILTER (WHERE "state" IS NULL) AS unknowns
FROM "daily_readings" WHERE "day" = 'Mon'
```

保留前导零，按原值计数。同一实体可能多码，同一码也可能跨来源复用。无业务映射规则只报不同文本键数和缺少的规则，不推算实体数或上下界，不去零、转数值、匹配旁表或推测定宽。少量状态只报分布，缺完整码表或封闭约束用 text，省略 enum_values。

已有结果能回答就停。按目标说明范围和局限，找到一个反例就撤回相应的全称判断，结论、例外和使用建议都要与明细一致。仅分析不提交。
