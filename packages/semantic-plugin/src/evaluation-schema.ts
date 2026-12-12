import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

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
  CREATE TABLE IF NOT EXISTS execution_links (
    execution_id TEXT PRIMARY KEY REFERENCES batches(id), batch_id TEXT NOT NULL REFERENCES batches(id),
    original TEXT NOT NULL, source_digest TEXT NOT NULL, plan_digest TEXT, strategy TEXT NOT NULL CHECK (strategy IN ('A', 'B'))
  );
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

// Only names from the in-memory definition are interpolated into PRAGMAs.
function tableShape(db: DatabaseSync, name: string) {
  const columns = db.prepare(`PRAGMA main.table_xinfo("${name}")`).all();
  const keys = db.prepare(`PRAGMA main.foreign_key_list("${name}")`).all();
  // P0 also has an unused, defaulted allocation flag. Its strategy column
  // permits NULL in the schema, but every actual link must name A or B.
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
