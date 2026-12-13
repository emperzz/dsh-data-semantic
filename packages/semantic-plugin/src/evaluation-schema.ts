import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { strategyIds } from '../../semantic-eval/src/strategies.ts';

// Only identifiers from the built-in catalog are interpolated into the DDL.
const allowed = strategyIds.map(id => "'" + id.replaceAll("'", "''") + "'").join(', ');
const initial = "'A', 'B'";
export const expandsStrategies = strategyIds.some(id => id !== 'A' && id !== 'B');
function linkColumns(p0: boolean, ids = allowed) {
  return `(
    execution_id TEXT PRIMARY KEY REFERENCES batches(id), batch_id TEXT NOT NULL${p0 ? '' : ' REFERENCES batches(id)'},
    original TEXT NOT NULL, source_digest TEXT NOT NULL, plan_digest TEXT, strategy TEXT${p0 ? '' : ' NOT NULL'} CHECK (strategy IN (${ids}))
  )`;
}

// All persistent tables are installed together. Check existing stores against
// the same definition, before executing any schema statement on that store.
export const evaluationSchema = `
  CREATE TABLE IF NOT EXISTS previews (id TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS batches (
    id TEXT PRIMARY KEY, label TEXT NOT NULL, planned INTEGER NOT NULL, model_id TEXT NOT NULL,
    model_label TEXT NOT NULL, model TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL,
    active_question INTEGER, latest_job TEXT NOT NULL, reason TEXT, retryable INTEGER NOT NULL DEFAULT 1,
    frozen_digest TEXT
  );
  CREATE TABLE IF NOT EXISTS execution_links ${linkColumns(false)};
  CREATE INDEX IF NOT EXISTS executions_by_batch ON execution_links(batch_id);
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, action TEXT NOT NULL,
    state TEXT NOT NULL, input TEXT NOT NULL, reason TEXT, output TEXT
  );
  CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, input TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES jobs(id));
  CREATE TABLE IF NOT EXISTS containers (batch_id TEXT PRIMARY KEY REFERENCES batches(id), data TEXT NOT NULL);
  CREATE UNIQUE INDEX IF NOT EXISTS active_model_job ON jobs(batch_id) WHERE action IN ('start', 'resume') AND state IN ('queued', 'running');
  CREATE UNIQUE INDEX IF NOT EXISTS active_sample_job ON jobs(batch_id) WHERE action IN ('sample-confirm', 'start', 'resume') AND state IN ('queued', 'running');
  CREATE UNIQUE INDEX IF NOT EXISTS active_regrade_job ON jobs(batch_id) WHERE action = 'regrade' AND state IN ('queued', 'running');
  CREATE TABLE IF NOT EXISTS sample_settings (
    dataset_id TEXT NOT NULL, model_id TEXT NOT NULL, batch_size INTEGER NOT NULL CHECK(batch_size > 0),
    revision INTEGER NOT NULL, PRIMARY KEY (dataset_id, model_id)
  );
  CREATE TABLE IF NOT EXISTS sample_rounds (
    id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL, model_id TEXT NOT NULL, scope TEXT NOT NULL,
    total INTEGER NOT NULL CHECK(total > 0), question_order TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sample_round_pair ON sample_rounds(dataset_id, model_id);
  CREATE INDEX IF NOT EXISTS sample_round_scope ON sample_rounds(scope);
  CREATE TABLE IF NOT EXISTS sample_batches (
    batch_id TEXT PRIMARY KEY REFERENCES batches(id), round_id TEXT NOT NULL REFERENCES sample_rounds(id)
  );
  CREATE INDEX IF NOT EXISTS sample_batch_round ON sample_batches(round_id);
  CREATE TABLE IF NOT EXISTS sample_questions (
    round_id TEXT NOT NULL REFERENCES sample_rounds(id), question_id INTEGER NOT NULL,
    batch_id TEXT NOT NULL REFERENCES sample_batches(batch_id),
    PRIMARY KEY (round_id, question_id)
  );
  CREATE INDEX IF NOT EXISTS sample_question_batch ON sample_questions(batch_id);
  CREATE TABLE IF NOT EXISTS sample_grades (
    execution_id TEXT NOT NULL REFERENCES execution_links(execution_id), question_id INTEGER NOT NULL,
    PRIMARY KEY (execution_id, question_id)
  );
`;

// Only compare the DDL we publish. SQLite may quote a renamed table and
// preserve different spacing after ADD COLUMN. Never execute schema text from disk.
function linkLayout(db: DatabaseSync) {
  const normalize = (sql: string) => sql.replaceAll('"execution_links"', 'execution_links')
    .replace(/\s+/gu, ' ').replace(/\s*([(),])\s*/gu, '$1').trim();
  const table = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'execution_links'").get();
  if (!table || typeof table.sql !== 'string') return;
  const sql = normalize(table.sql);
  for (const p0 of [true, false]) {
    if (sql === normalize('CREATE TABLE execution_links ' + linkColumns(p0))) return 'current';
    if (sql !== normalize('CREATE TABLE execution_links ' + linkColumns(p0, initial))) continue;
    const objects = db.prepare(`SELECT sql FROM sqlite_schema WHERE tbl_name = 'execution_links'
      AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all();
    if (objects.length !== 1 || typeof objects[0].sql !== 'string' ||
        normalize(objects[0].sql) !== normalize('CREATE INDEX executions_by_batch ON execution_links(batch_id)')) return;
    return p0 ? 'p0' : 'p1';
  }
}

export function installEvaluationSchema(db: DatabaseSync) {
  db.exec(evaluationSchema);
  if (!expandsStrategies) return;
  const layout = linkLayout(db);
  if (layout === 'current') return;
  if (!layout || !db.isTransaction) throw new Error('无法确认执行关联约束，不能扩展策略。');
  db.exec(`
    CREATE TABLE extended_links ${linkColumns(layout === 'p0')};
    INSERT INTO extended_links SELECT * FROM execution_links;
    DROP TABLE execution_links;
    ALTER TABLE extended_links RENAME TO execution_links;
    CREATE INDEX executions_by_batch ON execution_links(batch_id);
  `);
  if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('执行来源核验失败。');
}

// Only names from the in-memory definition are interpolated into PRAGMAs.
function tableShape(db: DatabaseSync, name: string) {
  const columns = db.prepare(`PRAGMA main.table_xinfo("${name}")`).all();
  const keys = db.prepare(`PRAGMA main.foreign_key_list("${name}")`).all();
  // P0 also has an unused, defaulted allocation flag. Its strategy column
  // permits NULL in the schema, but every actual link must name a built-in strategy.
  if (name === 'sample_questions' && columns.at(-1)?.name === 'graded' && columns.at(-1)?.dflt_value === '0') columns.pop();
  if (name === 'execution_links') {
    for (const column of columns) if (column.name === 'strategy') column.notnull = 0;
  }
  return {
    columns,
    // Both versions check the parent link and digest against actual rows.
    keys: keys.filter(key => name !== 'execution_links' || key.from !== 'batch_id')
      .map(({ id, ...key }) => key),
  };
}

export function supportsEvaluationSchema(db: DatabaseSync) {
  if (expandsStrategies && !linkLayout(db)) return false;
  const reference = new DatabaseSync(':memory:');
  try {
    reference.exec(evaluationSchema);
    const tables = db.prepare('PRAGMA main.table_list').all();
    for (const { name } of reference.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()) {
      if (typeof name !== 'string' || !tables.some(t => t.name === name && t.type === 'table' && t.wr === 0) ||
          !isDeepStrictEqual(tableShape(db, name), tableShape(reference, name))) return false;
    }
    // Partial unique indexes enforce different single-writer rules. Their
    // predicates matter as well as the indexed column and uniqueness.
    const indexes = "SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND sql LIKE 'CREATE UNIQUE INDEX%' ORDER BY name";
    return isDeepStrictEqual(db.prepare(indexes).all(), reference.prepare(indexes).all());
  } finally { reference.close(); }
}
