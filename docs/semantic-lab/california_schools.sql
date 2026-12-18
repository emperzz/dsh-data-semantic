-- 仅供验收者。SQLite / california_schools。各查询独立，可逐条执行。
-- C1 参考人数与成绩是否缺失。不要把 D 与 S 的人数相加。
SELECT rtype, NumTstTakr=0 AS no_takers,
       (AvgScrRead IS NULL AND AvgScrMath IS NULL AND AvgScrWrite IS NULL
        AND NumGE1500 IS NULL) AS scores_missing,
       COUNT(*) AS n, SUM(NumTstTakr) AS takers
FROM satscores GROUP BY 1,2,3 ORDER BY 1,2,3;

-- C2 保留主档全部实体。补零前先验证长度与唯一性。
SELECT length(cds) AS digits, COUNT(*) AS records FROM satscores GROUP BY 1;
WITH t AS (SELECT substr('0'||cds,-14) AS k FROM satscores)
SELECT COUNT(*) AS total,COUNT(DISTINCT k) AS unique_keys,
       COUNT(s.CDSCode) AS matches FROM t LEFT JOIN schools s ON s.CDSCode=t.k;
WITH t AS (SELECT substr('0'||cds,-14) AS k FROM satscores)
SELECT COUNT(*) AS missing_entities,COUNT(s.School) AS missing_named
FROM schools s LEFT JOIN t ON s.CDSCode=t.k WHERE t.k IS NULL;

-- C3 统计时分开学校与学区。
SELECT t.rtype, COUNT(*) AS joined,
       SUM(t.enroll12=f."Enrollment (K-12)") AS equal_enrollment
FROM satscores t JOIN frpm f ON f.CDSCode=substr('0'||t.cds,-14)
GROUP BY t.rtype;

-- C4 有值却不等和缺名是两类现象。
SELECT t.rtype, SUM(t.sname<>s.School) AS unequal_names,
       SUM(t.dname<>s.District) AS unequal_district_names
FROM satscores t JOIN schools s ON s.CDSCode=substr('0'||t.cds,-14)
GROUP BY t.rtype;
SELECT SUM(f."School Name"<>s.School) AS unequal_nonnull,
       SUM(f."School Name" IS NOT s.School) AS all_differences,
       SUM(s.School IS NULL) AS master_null
FROM frpm f JOIN schools s USING(CDSCode);

-- C5 按机构与有校名的记录分别统计。
SELECT "School Name",COUNT(*) AS n FROM frpm
WHERE "School Code"='0000000' GROUP BY 1;
SELECT COUNT(*) AS missing_entities,COUNT(s.School) AS missing_named
FROM schools s LEFT JOIN frpm f USING(CDSCode) WHERE f.CDSCode IS NULL;

-- C6 同名多个编码。
SELECT "District Name", COUNT(DISTINCT "District Code") AS codes
FROM frpm GROUP BY 1 HAVING COUNT(DISTINCT "District Code")>1;

-- C7 区分 0、1、NULL，核对两来源。
SELECT f."Charter School (Y/N)" AS flag, s.Charter,
       COUNT(*) AS n, COUNT(f."Charter Funding Type") AS funding_present
FROM frpm f JOIN schools s USING(CDSCode) GROUP BY 1,2;

-- C8 比较槽位和实体。
SELECT COUNT(AdmFName2) AS second, COUNT(AdmFName3) AS third,
       SUM(AdmFName2 IS NOT NULL AND AdmFName3 IS NOT NULL) AS overlap,
       SUM(AdmFName1<>AdmFName2 OR AdmLName1<>AdmLName2) AS name_diff
FROM schools;

-- C9 唯一性检验只看两列均有值的组合。
SELECT COUNT(*) AS duplicate_groups,SUM(n) AS affected
FROM (SELECT NCESDist,NCESSchool,COUNT(*) AS n FROM schools
      WHERE NCESDist IS NOT NULL AND NCESSchool IS NOT NULL
      GROUP BY 1,2 HAVING COUNT(*)>1);

-- C10 核对 12 个物理列的 NOT NULL 声明，0 表示 DDL 没有该约束。
SELECT 'frpm' AS tbl,name,"notnull" AS declared_not_null
FROM pragma_table_info('frpm')
WHERE name IN ('County Name','District Name','School Name','District Type',
 'School Type','Educational Option Type','Low Grade','High Grade','Enrollment (K-12)')
UNION ALL
SELECT 'schools',name,"notnull" FROM pragma_table_info('schools')
WHERE name IN ('SOCType','EdOpsName','EILName');

-- 清单外的候选修正。
SELECT DISTINCT "Low Grade" FROM frpm ORDER BY 1;
SELECT StatusType,SUM(Latitude IS NULL) AS lat_null,SUM(Longitude IS NULL) AS lon_null
FROM schools GROUP BY 1;

-- 第 19 题。按有校名的 SAT 学校级比较直接连接和补零后的第一名。
WITH ranked AS (
  SELECT 'direct' AS rule,s.School,t.AvgScrMath FROM satscores t
  JOIN schools s ON t.cds=s.CDSCode WHERE t.rtype='S'
  UNION ALL
  SELECT 'padded',s.School,t.AvgScrMath FROM satscores t
  JOIN schools s ON substr('0'||t.cds,-14)=s.CDSCode WHERE t.rtype='S'
)
SELECT rule,School,AvgScrMath FROM ranked r
WHERE AvgScrMath=(SELECT MAX(x.AvgScrMath) FROM ranked x WHERE r.rule=x.rule);

-- 第 27 题。把保留人群和关联规则分开检验。
SELECT COUNT(*) AS population, COUNT(t.cds) AS direct_match,
       COUNT(t.AvgScrWrite) AS direct_writing,COUNT(p.cds) AS padded_match,
       COUNT(p.AvgScrWrite) AS padded_writing
FROM schools s LEFT JOIN satscores t ON s.CDSCode=t.cds
LEFT JOIN satscores p ON p.cds=CASE WHEN substr(s.CDSCode,1,1)='0' THEN substr(s.CDSCode,2) ELSE s.CDSCode END
WHERE strftime('%Y',s.OpenDate)>'1991' OR strftime('%Y',s.ClosedDate)<'2000';
