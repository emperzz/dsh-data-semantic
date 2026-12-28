import { DatabaseSync, constants, type SQLOutputValue, type StatementSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { compareQueries } from './comparison.ts';
import { snapshotIdentity } from './snapshot.ts';
import {
  sqliteLimits, SQLiteSourceError, type SQLiteForeignKey, type SQLiteMetadata, type SQLiteRelation, type SQLiteResult,
  type SQLiteValue, type SQLiteWorkerRequest, type SQLiteWorkerResult,
} from './types.ts';

const sqliteError = 1;

type Relation = Pick<SQLiteRelation, 'kind' | 'name'>;
type ListedRelation = { name: string; kind: string };
function relationList(db: DatabaseSync): ListedRelation[] {
  const rows = db.prepare('PRAGMA main.table_list').all() as { name: string; type: string; schema: string }[];
  return rows.filter(({ schema }) => schema === 'main').map(({ name, type }) => ({ name, kind: type }))
    .sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
}

function ordinaryRelation(relation: ListedRelation): relation is Relation {
  return (relation.kind === 'table' || relation.kind === 'view') && !relation.name.startsWith('sqlite_');
}
type ColumnRow = { name: string; type: string; notnull: number; dflt_value: string | null; pk: number; hidden: number };
type KeyRow = { id: number; seq: number; table: string; from: string; to: string | null; on_delete: string; on_update: string };

function readMetadata(db: DatabaseSync, relations: Relation[]): SQLiteMetadata {
  return { relations: relations.map(({ name, kind }) => {
    // Actual PRAGMA statements cannot be shadowed by a user table named pragma_table_xinfo, etc.
    const literal = `'${name.replaceAll("'", "''")}'`;
    let columns: SQLiteRelation['columns'];
    try {
      columns = (db.prepare(`PRAGMA main.table_xinfo(${literal})`).all() as ColumnRow[]).map((column) => ({
        name: column.name, type: column.type, notNull: Boolean(column.notnull), defaultValue: column.dflt_value,
        primaryKeyPosition: column.pk, generated: column.hidden === 2 ? 'virtual' : column.hidden === 3 ? 'stored' : null,
      }));
    } catch (error) {
      if (kind !== 'view' || !(error instanceof Error) || (error as { errcode?: number }).errcode !== sqliteError) throw error;
      return { name, kind, columns: [], foreignKeys: [], error: `无法读取视图列。${error.message}` };
    }
    const foreignKeys = new Map<number, SQLiteForeignKey>();
    const keys = kind === 'table' ? db.prepare(`PRAGMA main.foreign_key_list(${literal})`).all() as KeyRow[] : [];
    for (const key of keys.sort((left, right) => left.id - right.id || left.seq - right.seq)) {
      let foreignKey = foreignKeys.get(key.id);
      if (!foreignKey) {
        foreignKey = { id: key.id, table: key.table, onDelete: key.on_delete, onUpdate: key.on_update, columns: [] };
        foreignKeys.set(key.id, foreignKey);
      }
      foreignKey.columns.push({ from: key.from, to: key.to });
    }
    return { name, kind, columns, foreignKeys: [...foreignKeys.values()] };
  }) };
}

function skipTrivia(sql: string): string {
  while (sql.length) {
    const rest = sql.replace(/^[ \t\n\r\v\f\uFEFF]+/u, '');
    if (rest.startsWith('--')) {
      const end = rest.indexOf('\n');
      sql = end < 0 ? '' : rest.slice(end + 1);
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/', 2);
      sql = end < 0 ? '' : rest.slice(end + 2);
    } else {
      return rest;
    }
  }
  return sql;
}

function resultValue(value: SQLOutputValue): SQLiteValue {
  if (typeof value === 'bigint') {
    return Number.isSafeInteger(Number(value)) ? Number(value) : { type: 'integer', value: String(value) };
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return { type: 'real', value: String(value) };
  if (value instanceof Uint8Array) return { type: 'blob', hex: Buffer.from(value).toString('hex') };
  return value;
}

// Unknown functions (including date/time functions with implicit 'now') still run normally.
const stableFunctions = new Set(['typeof', 'hex', 'count', 'sum', 'total', 'avg', 'min', 'max', 'round', 'abs',
  'coalesce', 'nullif', 'ifnull', 'length', 'lower', 'upper', 'like', 'glob', 'substr', 'substring', 'trim']);

function authorizeQueries(db: DatabaseSync, relations: ListedRelation[], onFunction?: (name: string) => void): void {
  const readable = new Set(['sqlite_master', 'sqlite_schema', ...relations.filter(ordinaryRelation).map(({ name }) => name)]);
  const otherRelations = new Set(relations.filter(({ name }) => !readable.has(name)).map(({ name }) => name.toLowerCase()));
  for (const { name } of db.prepare('PRAGMA module_list').all()) otherRelations.add(String(name).toLowerCase());
  // SQLITE_INNOCUOUS marks built-in functions that have no side effects or external inputs.
  const functionRows = db.prepare('PRAGMA function_list').all() as { name: string; builtin: number; flags: number }[];
  const functions = new Set(functionRows.filter(({ builtin, flags }) => builtin === 1 && (flags & 0x200000) !== 0).map(({ name }) => name));
  db.setAuthorizer((action, first, second, schema) => {
    if (action === constants.SQLITE_SELECT || action === constants.SQLITE_RECURSIVE) return constants.SQLITE_OK;
    if (action === constants.SQLITE_READ && first !== null) {
      if (schema === 'main' && readable.has(first)) return constants.SQLITE_OK;
      // SQLite reports count(*) on a table or CTE without a schema or column.
      if (schema === null && second === '' && (readable.has(first) ||
          (!otherRelations.has(first.toLowerCase()) && !/^(?:pragma|sqlite)_/iu.test(first)))) {
        return constants.SQLITE_OK;
      }
    }
    if (action === constants.SQLITE_FUNCTION && second !== null && functions.has(second.toLowerCase())) {
      onFunction?.(second.toLowerCase());
      return constants.SQLITE_OK;
    }
    return constants.SQLITE_DENY;
  });
}

function prepareQuery(db: DatabaseSync, sql: string): StatementSync {
  const singleQuery = new SQLiteSourceError(422, '只允许单条只读 SELECT、WITH 或 VALUES 查询。');
  if (typeof sql !== 'string' || sql.length > sqliteLimits.sqlLength || sql.includes('\0') ||
      !/^(?:SELECT|WITH|VALUES)\b/iu.test(skipTrivia(sql))) throw singleQuery;
  const statement = db.prepare(sql);
  // Node prepares the first statement only. SQLite's own statement boundary handles quoted SQL correctly.
  if (!sql.startsWith(statement.sourceSQL) || skipTrivia(sql.slice(statement.sourceSQL.length))) throw singleQuery;
  if (!statement.columns().length) throw singleQuery;
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  return statement;
}

function readQuery(statement: StatementSync, maxRows: number): SQLiteResult {
  const columns = statement.columns().map(({ name }) => name);
  const rows: SQLiteValue[][] = [];
  let bytes = Buffer.byteLength(JSON.stringify(columns));
  if (bytes > sqliteLimits.resultBytes) throw new SQLiteSourceError(422, 'SQLite 查询的结果列超过体积上限。');
  for (const values of statement.iterate() as unknown as Iterable<SQLOutputValue[]>) {
    if (rows.length === maxRows) {
      return { returned_rows: rows.length, truncated: true, truncation_reason: 'row_limit', columns, rows };
    }
    const row = values.map(resultValue);
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes > sqliteLimits.resultBytes) {
      return { returned_rows: rows.length, truncated: true, truncation_reason: 'byte_limit', columns, rows };
    }
    rows.push(row);
  }
  return { returned_rows: rows.length, truncated: false, columns, rows };
}

function run({ path, snapshot, read }: SQLiteWorkerRequest): SQLiteWorkerResult {
  function checkSnapshot() {
    if (snapshot !== snapshotIdentity(path)) throw new SQLiteSourceError(409, 'SQLite 数据库在读取期间发生变化，请使用稳定快照。');
  }
  try {
    checkSnapshot();
    const uri = pathToFileURL(path);
    uri.search = 'mode=ro&immutable=1';
    const db = new DatabaseSync(uri.href, {
      readOnly: true, allowExtension: false,
      enableDoubleQuotedStringLiterals: read.kind === 'compare' || (read.kind === 'query' && read.scoring === true),
    });
    let data;
    try {
      checkSnapshot();
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA hard_heap_limit=67108864;');
      const relations = relationList(db);
      if (read.kind === 'metadata') {
        const selected = relations.filter(ordinaryRelation).filter(({ name }) => read.table === undefined || name === read.table);
        if (read.table !== undefined && !selected.length) {
          throw new SQLiteSourceError(422, '未找到同名普通表或视图。请核对 table 的原名与大小写，或省略 table 查看全库结构。');
        }
        data = readMetadata(db, selected);
      } else {
        const encoding = read.kind === 'compare' ? String(db.prepare('PRAGMA encoding').get()?.encoding) : '';
        authorizeQueries(db, relations, read.kind === 'compare' && read.captureSmall ? name => {
          if (!stableFunctions.has(name)) read.captureSmall = false;
        } : undefined);
        data = read.kind === 'query' ? readQuery(prepareQuery(db, read.sql), read.maxRows) :
          compareQueries(db, encoding, (sql) => prepareQuery(db, sql), read, (stage, birdEqual) => process.send?.({ stage, birdEqual }));
      }
    } finally {
      db.close();
    }
    checkSnapshot();
    return { data };
  } catch (error) {
    if (error instanceof SQLiteSourceError) return { error: { status: error.status, message: error.message } };
    const message = error instanceof Error ? error.message : '';
    const code = (error as { errcode?: number }).errcode;
    if (code === 23 || code === 8 || /not authorized|prohibited/iu.test(message)) {
      return { error: { status: 422, message: 'SQLite 已拒绝超出只读查询权限的操作。' } };
    }
    return { error: { status: 422, message: `SQLite ${read.kind === 'metadata' ? '结构读取' : '查询'}失败。${message}` } };
  }
}

process.once('message', (message: SQLiteWorkerRequest) => {
  const result = run(message);
  process.send?.(result, () => process.disconnect?.());
});
