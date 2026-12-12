import { createHash, randomInt, randomUUID } from 'node:crypto';
import { EvaluationError, type BatchState, type EvaluationControl, type EvaluationPair, type PreviewData, type Strategy } from './evaluation-control.ts';

type RoundSource = Omit<PreviewData, 'sampling'>;
type RoundRecord = { id: string; scope: string; total: number; question_order: string };
type Grades = Record<Strategy, number>;
type Setting = { batchSize: number; revision: number };
export type EvaluationRound = { roundId: string; total: number; assigned: number; graded: Grades; remaining: number;
  latestBatch?: { batchId: string; planned: number; graded: Grades; state: BatchState } };
export type EvaluationSampling = { batchSize: number; current?: EvaluationRound; rounds: EvaluationRound[] };
type ResultRound = { strategy: Strategy | null; assigned: number; roundId: string; datasetId: string; modelId: string; total: number; graded: number };
type RoundRun = { batchId: string; executionId: string };

export function roundScope({ datasetId, modelId, source, model }: RoundSource) {
  return createHash('sha256').update(JSON.stringify([datasetId, modelId, source.digest, source.snapshotId, model])).digest('hex');
}

function shuffle(ids: number[]) {
  const order = ids.slice();
  for (let end = order.length - 1; end > 0; end--) {
    const other = randomInt(end + 1);
    [order[end], order[other]] = [order[other], order[end]];
  }
  return order;
}

export class EvaluationRounds {
  private readonly control: EvaluationControl;

  constructor(control: EvaluationControl) {
    this.control = control;
    this.db.exec(`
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
        batch_id TEXT NOT NULL REFERENCES sample_batches(batch_id), graded INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (round_id, question_id)
      );
      CREATE INDEX IF NOT EXISTS sample_question_batch ON sample_questions(batch_id);
      CREATE TABLE IF NOT EXISTS sample_grades (
        execution_id TEXT NOT NULL REFERENCES execution_links(execution_id), question_id INTEGER NOT NULL,
        PRIMARY KEY (execution_id, question_id)
      );
      -- Old rounds retain their original source. Historical supplementary runs stay in the batch browser.
      CREATE TEMP VIEW IF NOT EXISTS sample_progress AS
        SELECT q.round_id, q.batch_id, q.question_id, q.batch_id AS execution_id, 'A' AS strategy, q.graded
        FROM sample_questions q JOIN batches b ON b.id = q.batch_id WHERE b.frozen_digest IS NULL
        UNION ALL
        SELECT q.round_id, q.batch_id, q.question_id, e.execution_id, e.strategy, g.question_id IS NOT NULL
        FROM sample_questions q JOIN execution_links e ON e.batch_id = q.batch_id
        JOIN batches b ON b.id = e.execution_id
        LEFT JOIN sample_grades g ON g.execution_id = e.execution_id AND g.question_id = q.question_id
        WHERE e.strategy IS NOT NULL AND b.state <> 'prepare_failed';
    `);
  }

  private get db() { return this.control.db; }

  private settings({ datasetId, modelId }: EvaluationPair) {
    return this.db.prepare('SELECT batch_size AS batchSize, revision FROM sample_settings WHERE dataset_id = ? AND model_id = ?')
      .get(datasetId, modelId) as Setting | undefined ?? { batchSize: 200, revision: 0 };
  }

  setBatchSize({ datasetId, modelId }: EvaluationPair, batchSize: number) {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new EvaluationError('invalid_request', 400);
    this.db.prepare(`INSERT INTO sample_settings VALUES (?, ?, ?, 1)
      ON CONFLICT(dataset_id, model_id) DO UPDATE SET batch_size = excluded.batch_size, revision = revision + 1
      WHERE batch_size != excluded.batch_size`).run(datasetId, modelId, batchSize);
    return { batchSize };
  }

  private latest(scope: string) {
    return this.db.prepare('SELECT * FROM sample_rounds WHERE scope = ? ORDER BY rowid DESC LIMIT 1').get(scope) as RoundRecord | undefined;
  }

  private assigned(roundId: string) {
    return (this.db.prepare('SELECT COUNT(*) AS count FROM sample_questions WHERE round_id = ?')
      .get(roundId) as { count: number }).count;
  }

  private grades(roundId: string, batchId?: string): Grades {
    const rows = this.db.prepare(`SELECT strategy, SUM(graded) AS count FROM sample_progress
      WHERE round_id = ? AND (? IS NULL OR batch_id = ?) GROUP BY strategy`)
      .all(roundId, batchId ?? null, batchId ?? null) as { strategy: Strategy; count: number }[];
    const grades = { A: 0, B: 0 };
    for (const row of rows) grades[row.strategy] = row.count;
    return grades;
  }

  private lastBatch(roundId: string) {
    return this.db.prepare(`SELECT b.id AS batchId, b.planned, b.state FROM sample_batches s
      JOIN batches b ON b.id = s.batch_id WHERE s.round_id = ? ORDER BY s.rowid DESC LIMIT 1`)
      .get(roundId) as { batchId: string; planned: number; state: BatchState } | undefined;
  }

  private summarize(round: RoundRecord): EvaluationRound {
    const assigned = this.assigned(round.id);
    const latest = this.lastBatch(round.id);
    return { roundId: round.id, total: round.total, assigned, graded: this.grades(round.id),
      remaining: round.total - assigned,
      latestBatch: latest && { ...latest, graded: this.grades(round.id, latest.batchId) } };
  }

  sampling(pair: EvaluationPair, scope?: string): EvaluationSampling {
    return this.control.transaction(() => {
      const rounds = this.db.prepare('SELECT * FROM sample_rounds WHERE dataset_id = ? AND model_id = ? ORDER BY rowid DESC')
        .all(pair.datasetId, pair.modelId) as RoundRecord[];
      const current = rounds.findIndex((row) => row.scope === scope);
      const summaries = rounds.map((round) => this.summarize(round));
      return { batchSize: this.settings(pair).batchSize, current: summaries[current], rounds: summaries };
    });
  }

  round(id: string) {
    return this.control.transaction(() => {
      const round = this.db.prepare('SELECT * FROM sample_rounds WHERE id = ?').get(id) as RoundRecord | undefined;
      if (!round) throw new EvaluationError('not_found', 404);
      return this.summarize(round);
    });
  }

  private position(scope: string) {
    const round = this.latest(scope);
    const assigned = round ? this.assigned(round.id) : 0;
    const latest = round && this.lastBatch(round.id);
    const pending = latest && (latest.state === 'preparing' || latest.state === 'prepare_failed');
    return { round, assigned, pending, startsRound: !round || assigned === round.total };
  }

  preview(data: RoundSource) {
    const scope = roundScope(data);
    const { round, assigned, pending, startsRound } = this.position(scope);
    if (pending) throw new EvaluationError('sampling_pending', 409);
    const { batchSize, revision } = this.settings(data);
    const order = startsRound ? shuffle(data.questionIds) : JSON.parse(round!.question_order) as number[];
    const offset = startsRound ? 0 : assigned;
    const questionIds = order.slice(offset, offset + batchSize);
    return { ...this.control.issuePreview({ ...data, questionIds, sampling: {
      scope, settingsRevision: revision, previous: round?.id ?? null, assigned, ...(startsRound && { order }),
    } }), available: order.length - offset, startsRound };
  }

  // Called within the same write transaction as batch creation and its command receipt.
  allocate(preview: PreviewData, batchId: string) {
    const selection = preview.sampling;
    if (!selection || selection.scope !== roundScope(preview)) throw new EvaluationError('sampling_stale', 409);
    const { batchSize, revision } = this.settings(preview);
    const { round, assigned, pending, startsRound } = this.position(selection.scope);
    if (revision !== selection.settingsRevision || (round?.id ?? null) !== selection.previous || assigned !== selection.assigned ||
        pending || startsRound !== !!selection.order) throw new EvaluationError('sampling_stale', 409);
    const order = selection.order ?? JSON.parse(round!.question_order) as number[];
    const offset = startsRound ? 0 : assigned;
    const selected = order.slice(offset, offset + batchSize);
    if (!selected.length || selected.length !== preview.questionIds.length ||
        selected.some((id, index) => id !== preview.questionIds[index])) throw new EvaluationError('sampling_stale', 409);
    const roundId = startsRound ? randomUUID() : round!.id;
    if (startsRound) this.db.prepare('INSERT INTO sample_rounds VALUES (?, ?, ?, ?, ?, ?)')
      .run(roundId, preview.datasetId, preview.modelId, selection.scope, order.length, JSON.stringify(order));
    this.db.prepare('INSERT INTO sample_batches VALUES (?, ?)').run(batchId, roundId);
    const insert = this.db.prepare('INSERT INTO sample_questions(round_id, question_id, batch_id) VALUES (?, ?, ?)');
    for (const id of selected) insert.run(roundId, id, batchId);
  }

  roundId(batchId: string) {
    return (this.db.prepare('SELECT round_id FROM sample_batches WHERE batch_id = ?').get(batchId) as
      { round_id: string } | undefined)?.round_id;
  }

  resultRounds() {
    const rows = this.db.prepare(`
      WITH runs AS (
        SELECT round_id, batch_id, execution_id, strategy, SUM(graded) AS graded
        FROM sample_progress GROUP BY round_id, batch_id, execution_id, strategy
      )
      SELECT r.id AS roundId, r.dataset_id AS datasetId, r.model_id AS modelId, r.total, p.strategy,
        (SELECT COUNT(*) FROM sample_questions q WHERE q.round_id = r.id) AS assigned,
        COALESCE(SUM(p.graded), 0) AS graded,
        json_group_array(json_object('batchId', p.batch_id, 'executionId', p.execution_id) ORDER BY b.rowid)
          FILTER (WHERE p.execution_id IS NOT NULL) AS sources
      FROM sample_rounds r LEFT JOIN runs p ON p.round_id = r.id
      LEFT JOIN sample_batches b ON b.batch_id = p.batch_id
      GROUP BY r.id, p.strategy ORDER BY r.rowid DESC`).all() as (ResultRound & { sources: string })[];
    return rows.map(({ sources, ...round }) => {
      const runs = JSON.parse(sources) as RoundRun[];
      const batchIds = round.strategy ? runs.map(run => run.batchId) :
        (this.db.prepare('SELECT batch_id FROM sample_batches WHERE round_id = ? ORDER BY rowid')
          .all(round.roundId) as { batch_id: string }[]).map(row => row.batch_id);
      return { ...round, runs, batchIds };
    });
  }

  resultQuestions(roundId: string, strategy: Strategy) {
    return this.db.prepare(`SELECT execution_id AS executionId, question_id AS questionId, graded
      FROM sample_progress WHERE round_id = ? AND strategy = ?`).all(roundId, strategy) as
      { executionId: string; questionId: number; graded: number }[];
  }

  grade(executionId: string, questionId: number) {
    const link = this.control.execution(executionId);
    if (link) {
      if (!link.strategy) return false;
      return this.db.prepare(`INSERT OR IGNORE INTO sample_grades
        SELECT ?, question_id FROM sample_questions WHERE batch_id = ? AND question_id = ?`)
        .run(executionId, link.batch_id, questionId).changes !== 0;
    }
    return this.db.prepare(`UPDATE sample_questions SET graded = 1 WHERE batch_id = ? AND question_id = ? AND graded = 0
      AND EXISTS (SELECT 1 FROM batches WHERE id = batch_id AND frozen_digest IS NULL)`)
      .run(executionId, questionId).changes !== 0;
  }

  unfinishedExecutions() {
    return this.db.prepare('SELECT DISTINCT execution_id AS executionId FROM sample_progress WHERE graded = 0')
      .all() as { executionId: string }[];
  }
}
