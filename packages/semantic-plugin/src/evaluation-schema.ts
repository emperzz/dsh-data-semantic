import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { strategyIds } from '../../semantic-eval/src/strategies.ts';

// Only identifiers from the built-in catalog are interpolated into the DDL.
const allowed = strategyIds.map(id => "'" + id.replaceAll("'", "''") + "'").join(', ');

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
    original TEXT NOT NULL, source_digest TEXT NOT NULL, plan_digest TEXT, strategy TEXT NOT NULL CHECK (strategy IN (${allowed}))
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

// Compare the complete published definitions, including CHECK clauses and
// partial indexes. SQLite can quote the table name after a rename.
function definitions(db: DatabaseSync) {
  return db.prepare("SELECT type, name, sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name")
    .all().map(({ type, name, sql }) => [type, name, typeof sql === 'string' && sql
      .replace(/^CREATE TABLE "execution_links"/u, 'CREATE TABLE execution_links')
      .replace(/\s+/gu, ' ').replace(/\s*([(),])\s*/gu, '$1').trim()]);
}

const abc = "'A', 'B', 'C'";
function referenceDefinitions(schema: string) {
  const reference = new DatabaseSync(':memory:');
  try {
    reference.exec(schema);
    return definitions(reference);
  } finally { reference.close(); }
}

const currentDefinitions = referenceDefinitions(evaluationSchema);
const abcDefinitions = referenceDefinitions(evaluationSchema.replace(allowed, abc));

export function evaluationFormat(db: DatabaseSync) {
  const actual = definitions(db);
  if (db.prepare('PRAGMA foreign_key_check').get()) return;
  if (isDeepStrictEqual(actual, currentDefinitions)) return 'current';
  if (isDeepStrictEqual(actual, abcDefinitions) &&
      !db.prepare("SELECT 1 FROM execution_links WHERE strategy NOT IN ('A','B','C') LIMIT 1").get()) return 'abc';
}

// SQLite cannot widen a CHECK in place. Rebuild its table and referencing
// grades together, only inside the first confirmed D reservation transaction.
export function enableSemanticStrategy(db: DatabaseSync) {
  if (!db.isTransaction) throw new Error('Missing execution reservation transaction');
  const format = evaluationFormat(db);
  if (format === 'current') return;
  if (format !== 'abc') throw new Error('Unsupported evaluation schema');
  db.exec(`
    ALTER TABLE sample_grades RENAME TO previous_grades;
    ALTER TABLE execution_links RENAME TO previous_links;
    DROP INDEX executions_by_batch;
    ${evaluationSchema}
    INSERT INTO execution_links SELECT * FROM previous_links;
    INSERT INTO sample_grades SELECT * FROM previous_grades;
    DROP TABLE previous_grades;
    DROP TABLE previous_links;
  `);
  if (evaluationFormat(db) !== 'current') throw new Error('Cannot extend evaluation schema');
}
