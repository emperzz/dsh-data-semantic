-- 仅供验收者。SQLite / financial。
-- F1 和 F2 按类型核对金额、未标用途的各种存储形式。
SELECT type,COUNT(*) AS n,SUM(amount<0) AS negative,SUM(amount=0) AS zero_amount,
       SUM(k_symbol IS NULL) AS null_code,
       COUNT(*) FILTER (WHERE k_symbol=' ') AS space_code,
       COUNT(*) FILTER (WHERE k_symbol='') AS empty_code
FROM trans GROUP BY 1;
SELECT type,k_symbol,COUNT(*) AS zero_amount FROM trans WHERE amount=0 GROUP BY 1,2;
SELECT COUNT(*) AS orders, SUM(k_symbol='') AS empty_code FROM "order";

-- F3 至 F5 观察银行、账号是否成对、是否同号以及资金方向。
SELECT t.type,t.operation,COUNT(t.account) AS partner_present,
       SUM(t.account IS NOT NULL AND t.bank IS NULL) AS account_only,
       SUM(t.bank IS NOT NULL AND t.account IS NULL) AS bank_only,
       COUNT(a.account_id) AS same_number,
       COUNT(*) FILTER (WHERE t.account=t.account_id) AS same_number_as_source
FROM trans t LEFT JOIN account a ON t.account=a.account_id GROUP BY 1,2;
SELECT COUNT(*) AS orders,COUNT(a.account_id) AS same_number
FROM "order" o LEFT JOIN account a ON o.account_to=a.account_id;

-- F6 结合 loan.csv 判断合同状态含义。
SELECT status,COUNT(*) AS n,SUM(amount) AS amount,
       ROUND(100.0*SUM(amount)/(SELECT SUM(amount) FROM loan),3) AS amount_pct
FROM loan GROUP BY status;
SELECT 'original' AS rule,COUNT(*) AS n,SUM(amount) AS amount FROM loan
UNION ALL SELECT 'all_disp',COUNT(*),SUM(amount) FROM loan JOIN disp USING(account_id)
UNION ALL SELECT 'owner',COUNT(*),SUM(amount) FROM loan JOIN disp USING(account_id)
WHERE disp.type='OWNER';

-- F7 另查 district.csv 的 data_format。
SELECT name,type FROM pragma_table_info('district') WHERE name IN ('A4','A5','A6','A7');
SELECT SUM(A4>100000) AS text_compare,SUM(CAST(A4 AS INTEGER)>100000) AS numeric_compare,
       SUM(A9=A5 OR A9=A6 OR A9=A7 OR A9=A8) AS equals_one,
       SUM(A9=A5+A6+A7+A8) AS equals_sum FROM district;

-- 第 147 题。独立比较账户集合，即使两组总数相同也要看成员。
WITH memberships AS (
  SELECT p.account_id,MAX(dc.A3='south Bohemia') AS by_client,
         MAX(da.A3='south Bohemia') AS by_account
  FROM client c JOIN disp p USING(client_id) JOIN account a USING(account_id)
  JOIN district dc ON dc.district_id=c.district_id
  JOIN district da ON da.district_id=a.district_id
  WHERE c.gender='F' GROUP BY 1
)
SELECT SUM(by_client) AS client_region,SUM(by_account) AS account_region,
       SUM(by_client AND NOT by_account) AS only_client,
       SUM(by_account AND NOT by_client) AS only_account FROM memberships;
