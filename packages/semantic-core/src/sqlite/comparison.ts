import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite';
import { largeComparisonLimits, sqliteComparisonLimits, SQLiteSourceError, type SmallPrediction, type SQLiteRead, type SQLiteComparison, type SQLiteComparisonStage } from './types.ts';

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

function matchesProjection(predicted: Iterable<string>, expected: Set<string>, submittedWidth: number, referenceWidth: number) {
  if (submittedWidth < referenceWidth) return false;
  const prediction = Array.from(predicted, (key) => JSON.parse(key) as unknown[]);
  const reference = Array.from(expected, (key) => JSON.parse(key) as unknown[]);
  if (!reference.length || !prediction.length) return reference.length === prediction.length;
  if (prediction.length < reference.length) return false;
  const project = (rows: unknown[][], columns: number[]) =>
    new Set(rows.map((row) => JSON.stringify(columns.map((column) => row[column]))));
  const predictionColumns = Array.from({ length: submittedWidth }, (_, column) => project(prediction, [column]));
  const referenceColumns = Array.from({ length: referenceWidth }, (_, column) => {
    const values = project(reference, [column]);
    return { column, candidates: predictionColumns.flatMap((candidate, index) => equalSets(candidate, values) ? [index] : []) };
  }).sort((left, right) => left.candidates.length - right.candidates.length);
  if (referenceColumns.some(({ candidates }) => !candidates.length)) return false;
  const referenceOrder = referenceColumns.map(({ column }) => column);
  const selected: number[] = [];
  const used = new Set<number>();
  function search(depth: number): boolean {
    const prefix = project(reference, referenceOrder.slice(0, depth + 1));
    for (const candidate of referenceColumns[depth].candidates) {
      if (used.has(candidate)) continue;
      selected.push(candidate);
      if (equalSets(project(prediction, selected), prefix)) {
        if (depth + 1 === referenceWidth) return true;
        used.add(candidate);
        if (search(depth + 1)) return true;
        used.delete(candidate);
      }
      selected.pop();
    }
    return false;
  }
  return search(0);
}

function equalSets(left: Set<string>, right: Set<string>) {
  if (left.size !== right.size) return false;
  for (const key of left) if (!right.has(key)) return false;
  return true;
}

export function compareQueries(db: DatabaseSync, encoding: string, prepare: (sql: string) => StatementSync,
    queries: Extract<SQLiteRead, { kind: 'compare' }>,
    reportStage: (stage: SQLiteComparisonStage, birdEqual?: boolean) => void): SQLiteComparison {
  const limits = queries.largeResults ? largeComparisonLimits : sqliteComparisonLimits;
  const decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: true });
  const prediction = new Map<string, boolean>();
  const reference = queries.projectColumns ? new Set<string>() : undefined;
  const widths = { prediction: 0, reference: 0 };
  let unmatched = 0;
  let extra = false;
  let smallPrediction: SmallPrediction | undefined;

  for (const stage of ['prediction', 'reference'] as const) {
    if (stage === 'prediction' && queries.validated) {
      widths.prediction = queries.validated.width;
      for (const key of queries.validated.keys) prediction.set(key, false);
      unmatched = prediction.size;
      continue;
    }
    reportStage(stage);
    const start = performance.now();
    try {
      let bytes = 0;
      let rows = 0;
      const statement = losslessStatement(db, prepare(queries[stage]));
      widths[stage] = statement.columns().length;
      for (const row of statement.iterate() as unknown as Iterable<SQLOutputValue[]>) {
        if (++rows > limits.maxRows) throw new ResultLimit('SQLite 结果超过评分行数上限。');
        const key = rowKey(row, decoder);
        bytes += Buffer.byteLength(key) + 1;
        if (bytes > limits.resultBytes) throw new ResultLimit('SQLite 结果超过评分体积上限。');
        const seen = prediction.get(key);
        if (stage === 'prediction') {
          if (seen === undefined) {
            prediction.set(key, false);
            unmatched++;
          }
        } else {
          reference?.add(key);
          if (seen === undefined) {
            extra = true;
          } else if (!seen) {
            prediction.set(key, true);
            unmatched--;
          }
        }
      }
      if (stage === 'prediction' && queries.captureSmall && rows <= 256 && bytes <= 64 * 1024) {
        smallPrediction = { keys: [...prediction.keys()], width: widths.prediction, elapsedMs: Math.ceil(performance.now() - start) };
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
  const birdEqual = !extra && unmatched === 0;
  if (!reference) return { equal: birdEqual, ...(smallPrediction && { smallPrediction }) };
  reportStage('infrastructure', birdEqual);
  const equal = widths.prediction >= widths.reference && (birdEqual ||
    matchesProjection(prediction.keys(), reference, widths.prediction, widths.reference));
  return { equal, birdEqual };
}
