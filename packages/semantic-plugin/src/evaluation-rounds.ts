import { createHash, randomInt, randomUUID } from 'node:crypto';
import { mapStrategies } from '../../semantic-eval/src/strategies.ts';
import type { DatabaseSync } from 'node:sqlite';
import { messages, type JobRecord } from './evaluation-control.ts';
import type { RoundPlan } from './evaluation-api.ts';
import { EvaluationError, type BatchState, type EvaluationControl, type EvaluationPair, type PreviewData, type Strategy } from './evaluation-control.ts';

type RoundSource = Omit<PreviewData, 'sampling'>;
type RoundRecord = { id: string; scope: string; total: number; question_order: string; dataset_id: string; model_id: string };
type AllocationRow = { batchId: string; roundId: string; input: string | null; ids: string };
export type RoundAllocation = { round: RoundRecord; batches: AllocationRow[] };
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

// Keep the large private checkpoint map inside SQLite. Reports run this once
// in the shared report worker. A pause uses its own open write transaction.
export function readRoundPlans(db: DatabaseSync, roundId: string, planId?: string) {
  const plans = new Map<string, RoundPlan>();
  type Row = Pick<JobRecord, 'id' | 'state' | 'reason'> & {
    batchId: string; executionId: string; strategy: Strategy; createdAt: string; planId: string;
    planned: number; answers: number; awaiting: number; initialGraded: number;
  };
  const rows = db.prepare(`SELECT j.id, j.state, j.reason, j.batch_id AS executionId, e.batch_id AS batchId, e.strategy,
    json_extract(j.input, '$.schedule.planId') AS planId, json_extract(j.input, '$.schedule.createdAt') AS createdAt,
    json_extract(j.input, '$.schedule.planned') AS planned, json_extract(j.input, '$.schedule.initialGraded') AS initialGraded,
    json_array_length(j.input, '$.schedule.answers') AS answers, json_array_length(j.input, '$.schedule.awaiting') AS awaiting
    FROM jobs j JOIN execution_links e ON e.execution_id = j.batch_id
    LEFT JOIN sample_batches s ON s.batch_id = e.batch_id
    WHERE j.action IN ('start','resume')
      AND CASE WHEN COALESCE(s.round_id, e.batch_id) = ? AND j.input != '{}' THEN
        json_extract(j.input, '$.schedule.roundId') = ? AND json_extract(j.input, '$.schedule.batchId') = e.batch_id
        AND json_extract(j.input, '$.schedule.strategy') = e.strategy
        ${planId ? "AND json_extract(j.input, '$.schedule.planId') = ?" : ''} END
    ORDER BY j.rowid`)
    .all(roundId, roundId, ...(planId ? [planId] : [])) as Row[];
  for (const { id, reason, planId, createdAt, ...item } of rows) {
    if (!plans.has(planId)) plans.set(planId, { planId, roundId, createdAt, items: [] });
    plans.get(planId)!.items.push({ ...item, jobId: id, message: reason ? messages[reason] : undefined });
  }
  return [...plans.values()].reverse();
}

export class EvaluationRounds {
  private readonly control: EvaluationControl;

  constructor(control: EvaluationControl) {
    this.control = control;
    this.db.exec(`
      CREATE TEMP VIEW IF NOT EXISTS sample_progress AS
        SELECT q.round_id, q.batch_id, q.question_id, e.execution_id, e.strategy, g.question_id IS NOT NULL AS graded
        FROM sample_questions q JOIN execution_links e ON e.batch_id = q.batch_id
        JOIN batches b ON b.id = e.execution_id
        LEFT JOIN sample_grades g ON g.execution_id = e.execution_id AND g.question_id = q.question_id
        WHERE b.state <> 'prepare_failed';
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
    const grades = mapStrategies(() => 0);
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

  resultRuns(roundId: string) {
    return this.db.prepare(`SELECT DISTINCT p.batch_id AS batchId, p.execution_id AS executionId, p.strategy
      FROM sample_progress p LEFT JOIN sample_batches b ON b.batch_id = p.batch_id
      WHERE p.round_id = ? ORDER BY b.rowid, p.execution_id`)
      .all(roundId) as (RoundRun & { strategy: Strategy | null })[];
  }

  // Include reservations and frozen batches without an execution. The original
  // acceptance records bind the allocation to the dataset digest and model.
  allocations(id?: string) {
    const args = id ? [id] : [];
    const rounds = this.db.prepare('SELECT * FROM sample_rounds' + (id ? ' WHERE id = ?' : '')).all(...args) as RoundRecord[];
    const allocations = new Map<string, RoundAllocation>(rounds.map(round => [round.id, { round, batches: [] }]));
    const batches = this.db.prepare(`SELECT b.round_id AS roundId, b.batch_id AS batchId, j.input,
      (SELECT json_group_array(q.question_id ORDER BY q.rowid) FROM sample_questions q
        WHERE q.batch_id = b.batch_id AND q.round_id = b.round_id) AS ids
      FROM sample_batches b LEFT JOIN jobs j ON j.batch_id = b.batch_id AND j.action = 'sample-confirm'
      ${id ? 'WHERE b.round_id = ?' : ''} ORDER BY b.rowid`).all(...args) as AllocationRow[];
    for (const row of batches) allocations.get(row.roundId)?.batches.push(row);
    return [...allocations.values()];
  }

  allocation(id: string) {
    const [allocation] = this.allocations(id);
    if (!allocation) throw new EvaluationError('not_found', 404);
    const grades = this.db.prepare(`SELECT g.execution_id AS executionId, json_group_array(g.question_id) AS ids
      FROM sample_batches b JOIN execution_links e ON e.batch_id = b.batch_id
      JOIN sample_grades g ON g.execution_id = e.execution_id WHERE b.round_id = ? GROUP BY g.execution_id`)
      .all(id) as { executionId: string; ids: string }[];
    return { ...allocation, grades };
  }

  gradedIds(executionId: string) {
    const rows = this.db.prepare('SELECT question_id FROM sample_grades WHERE execution_id = ?')
      .all(executionId) as { question_id: number }[];
    return new Set(rows.map(row => row.question_id));
  }

  grade(executionId: string, questionId: number) {
    return this.db.prepare(`INSERT OR IGNORE INTO sample_grades
      SELECT e.execution_id, q.question_id FROM execution_links e JOIN sample_questions q ON q.batch_id = e.batch_id
      WHERE e.execution_id = ? AND q.question_id = ?`).run(executionId, questionId).changes !== 0;
  }

  plans(roundId: string, planId?: string) {
    return readRoundPlans(this.db, roundId, planId);
  }

  unfinishedExecutions() {
    return this.db.prepare('SELECT DISTINCT execution_id AS executionId FROM sample_progress WHERE graded = 0')
      .all() as { executionId: string }[];
  }
}
