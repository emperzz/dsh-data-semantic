import { createHash, randomInt, randomUUID } from 'node:crypto';
import { EvaluationError, type BatchState, type EvaluationControl, type EvaluationPair, type PreviewData } from './evaluation-control.ts';

type RoundSource = Omit<PreviewData, 'sampling'>;
type RoundRecord = { id: string; scope: string; total: number; question_order: string };
type Coverage = { assigned: number; graded: number };
type Setting = { batchSize: number; revision: number };
export type EvaluationRound = { roundId: string; total: number; graded: number; remaining: number;
  latestBatch?: { batchId: string; planned: number; graded: number; state: BatchState } };
export type EvaluationSampling = { batchSize: number; current?: EvaluationRound; rounds: EvaluationRound[] };
type ResultRound = { roundId: string; datasetId: string; modelId: string; total: number; graded: number };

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

  private coverage(roundId: string) {
    return this.db.prepare('SELECT COUNT(*) AS assigned, COALESCE(SUM(graded), 0) AS graded FROM sample_questions WHERE round_id = ?')
      .get(roundId) as Coverage;
  }

  private summarize(round: RoundRecord): EvaluationRound {
    const { assigned, graded } = this.coverage(round.id);
    const latestBatch = this.db.prepare(`SELECT batches.id AS batchId, planned, state,
      (SELECT COALESCE(SUM(graded), 0) FROM sample_questions WHERE batch_id = batches.id) AS graded
      FROM sample_batches JOIN batches ON batches.id = sample_batches.batch_id
      WHERE round_id = ? ORDER BY sample_batches.rowid DESC LIMIT 1`).get(round.id) as EvaluationRound['latestBatch'];
    return { roundId: round.id, total: round.total, graded, remaining: round.total - assigned, latestBatch };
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
    const { assigned, graded } = round ? this.coverage(round.id) : { assigned: 0, graded: 0 };
    return { round, assigned, graded, startsRound: !round || graded === round.total };
  }

  preview(data: RoundSource) {
    const scope = roundScope(data);
    const { round, assigned, graded, startsRound } = this.position(scope);
    if (assigned !== graded) throw new EvaluationError('sampling_pending', 409);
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
    const { round, assigned, graded, startsRound } = this.position(selection.scope);
    if (revision !== selection.settingsRevision || (round?.id ?? null) !== selection.previous || assigned !== selection.assigned ||
        assigned !== graded || startsRound !== !!selection.order) throw new EvaluationError('sampling_stale', 409);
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
      SELECT r.id AS roundId, r.dataset_id AS datasetId, r.model_id AS modelId, r.total,
        (SELECT COALESCE(SUM(graded), 0) FROM sample_questions WHERE round_id = r.id) AS graded,
        (SELECT json_group_array(batch_id ORDER BY rowid) FROM sample_batches WHERE round_id = r.id) AS batches
      FROM sample_rounds r ORDER BY r.rowid DESC`).all() as (ResultRound & { batches: string })[];
    return rows.map(({ batches, ...round }) => ({ ...round, batchIds: JSON.parse(batches) as string[] }));
  }

  resultQuestions(roundId: string) {
    return this.db.prepare(`SELECT batch_id AS batchId, question_id AS questionId, graded
      FROM sample_questions WHERE round_id = ?`).all(roundId) as
      { batchId: string; questionId: number; graded: number }[];
  }

  grade(batchId: string, questionId: number) {
    return this.db.prepare('UPDATE sample_questions SET graded = 1 WHERE batch_id = ? AND question_id = ? AND graded = 0')
      .run(batchId, questionId).changes !== 0;
  }

  unfinishedBatches() {
    return this.db.prepare('SELECT DISTINCT batch_id FROM sample_questions WHERE graded = 0').all() as { batch_id: string }[];
  }
}
