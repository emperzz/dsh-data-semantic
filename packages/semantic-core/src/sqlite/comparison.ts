import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite';
import { sqliteComparisonLimits, SQLiteSourceError, type SQLiteComparison, type SQLiteComparisonStage } from './types.ts';

class ResultLimit extends Error {}

function rowKey(row: SQLOutputValue[], decoder: TextDecoder): string {
  return JSON.stringify(row.map((value) => {
    // Python compares equal integers and reals by value, including exactly representable large integers.
    if (typeof value === 'number' && Number.isInteger(value)) value = BigInt(value);
    if (typeof value === 'bigint' || typeof value === 'number') return { number: String(value) };
    if (value instanceof Uint8Array) return { blob: Buffer.from(value).toString('hex') };
    if (typeof value === 'string') {
      try {
        return decoder.decode(Buffer.from(value, 'hex'));
      } catch {
        throw new SQLiteSourceError(422, 'SQLite 结果包含无法解码的文本。');
      }
    }
    return value;
  }));
}

function losslessStatement(db: DatabaseSync, original: StatementSync): StatementSync {
  if (original.sourceSQL !== original.expandedSQL) {
    throw new SQLiteSourceError(422, 'SQLite 评分 SQL 不接受未绑定的参数。');
  }
  const source = original.sourceSQL;
  const query = source.endsWith(';') ? source.slice(0, -1) : source;
  const alias = `evaluation_${randomUUID().replaceAll('-', '')}`;
  const columns = original.columns().map((_, index) => `c${index}`);
  // Node's TEXT conversion ends at NUL. Pass TEXT as hex and keep the other storage classes intact.
  const values = columns.map((column) => `CASE typeof(${column}) WHEN 'text' THEN hex(${column}) ELSE ${column} END`);
  // OFFSET prevents flattening so each original expression is evaluated just once per output row.
  // SQLite also accepts a comment terminated by EOF. The block closes it before adding the projection.
  const statement = db.prepare(`WITH ${alias}(${columns.join(',')}) AS (${query}\n/* end */\n)
    SELECT ${values.join(',')} FROM (SELECT * FROM ${alias} LIMIT -1 OFFSET 0)`);
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  return statement;
}

export function compareQueries(db: DatabaseSync, encoding: string, prepare: (sql: string) => StatementSync,
    queries: { prediction: string; reference: string },
    reportStage: (stage: SQLiteComparisonStage) => void): SQLiteComparison {
  const decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: true });
  const prediction = new Map<string, boolean>();
  let unmatched = 0;
  let extra = false;

  for (const stage of ['prediction', 'reference'] as const) {
    reportStage(stage);
    try {
      let bytes = 0;
      let rows = 0;
      const statement = losslessStatement(db, prepare(queries[stage]));
      for (const row of statement.iterate() as unknown as Iterable<SQLOutputValue[]>) {
        if (++rows > sqliteComparisonLimits.maxRows) throw new ResultLimit('SQLite 结果超过评分行数上限。');
        const key = rowKey(row, decoder);
        bytes += Buffer.byteLength(key) + 1;
        if (bytes > sqliteComparisonLimits.resultBytes) throw new ResultLimit('SQLite 结果超过评分体积上限。');
        const seen = prediction.get(key);
        if (stage === 'prediction') {
          if (seen === undefined) {
            prediction.set(key, false);
            unmatched++;
          }
        } else if (seen === undefined) {
          extra = true;
        } else if (!seen) {
          prediction.set(key, true);
          unmatched--;
        }
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const { errcode } = error as Error & { errcode?: number };
      const code = (errcode ?? 0) & 0xff;
      // SQLITE_NOMEM, SQLITE_FULL, SQLITE_TOOBIG can surface when stepping or preparing.
      if (error instanceof ResultLimit || code === 7 || code === 13 || code === 18) {
        return { kind: 'resource_limit', stage, message: error.message };
      }
      // SQLite syntax, data, and authorization errors are attributable to the running SQL.
      if (error instanceof SQLiteSourceError || [1, 3, 8, 19, 20, 23, 25].includes(code)) {
        return { kind: 'sql_error', stage, message: error.message };
      }
      throw error;
    } finally {
      reportStage('infrastructure');
    }
  }
  return { equal: !extra && unmatched === 0 };
}
