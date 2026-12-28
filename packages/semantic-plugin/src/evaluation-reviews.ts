import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { datasetDigest, type readItem, type BatchFiles } from '../../semantic-eval/src/batch.ts';
import { reviewLabels } from '../../semantic-eval/src/report-comparison.ts';
import type { DshModelDescriptor } from '../../semantic-eval/src/model-gateway.ts';
import type { JudgeResult } from './evaluation-judge.ts';
import type { ReviewJob, ReviewSummary, ReviewTarget } from './evaluation-api.ts';
import { EvaluationError, messages, uuidPattern, type EvaluationControl, type JobRecord } from './evaluation-control.ts';

export type ReviewRequest = {
  requestId: string; receipt: string; onlyMissing: boolean; targets: ReviewTarget[]; model: DshModelDescriptor; modelLabel: string;
};
export type ReviewInput = Omit<ReviewRequest, 'requestId' | 'receipt' | 'onlyMissing' | 'targets'> & {
  groupId: string; profile: string; version: string; createdAt: string; batchId: string;
  sources: Record<number, string>;
};
type Item = ReturnType<typeof readItem>;
export type ReviewOutput = Record<number, Pick<ReviewSummary, 'verdict'> & { digest: string }>;

export function reviewSource({ question, answer, result }: Item) {
  return datasetDigest(JSON.stringify([question, answer, result]));
}

export function reviewJobs(control: EvaluationControl): ReviewJob[] {
  const jobs = control.db.prepare(`SELECT j.id, j.batch_id, j.state, j.reason, j.input, e.strategy,
    (SELECT count(*) FROM json_each(j.output)) AS completed
    FROM jobs j JOIN execution_links e ON j.batch_id=e.execution_id WHERE j.action='review' ORDER BY j.rowid DESC`)
    .all() as (JobRecord & Pick<ReviewJob, 'strategy' | 'completed'>)[];
  return jobs.map(job => {
    const { groupId, profile, batchId, modelLabel, createdAt, sources } = JSON.parse(job.input) as ReviewInput;
    return { groupId, profile, batchId, modelLabel, createdAt, strategy: job.strategy,
      jobId: job.id, executionId: job.batch_id, state: job.state, completed: job.completed, total: Object.keys(sources).length,
      ...(job.reason && { message: messages[job.reason] }) };
  });
}

export function controlReviews(control: EvaluationControl, action: 'pause-review' | 'resume-review', groupId: string, requestId: string, jobId?: string) {
  const input = JSON.stringify(jobId ? [action, groupId, jobId] : [action, groupId]);
  return control.transaction(() => {
    if (control.receiptId(requestId, input)) return { groupId };
    const jobs = control.db.prepare(`SELECT id, batch_id, state FROM jobs WHERE action='review' AND json_extract(input,'$.groupId')=?`)
      .all(groupId) as Pick<JobRecord, 'id' | 'batch_id' | 'state'>[];
    const pause = action === 'pause-review';
    const targets = jobs.filter(({ id, state }) => jobId ? id === jobId && state === 'failed' :
      pause ? ['queued','running'].includes(state) : ['paused','interrupted','failed'].includes(state));
    if (!targets.length) throw new EvaluationError('conflict', 409);
    for (const { id, batch_id, state } of targets) {
      if (!pause && control.db.prepare("SELECT 1 FROM jobs WHERE action='review' AND batch_id=? AND state IN ('running','queued')").get(batch_id)) {
        throw new EvaluationError('conflict', 409);
      }
      const waiting = pause && state === 'running';
      control.db.prepare('UPDATE jobs SET state=?, reason=? WHERE id=?')
        .run(waiting ? 'running' : pause ? 'paused' : 'queued', waiting ? 'review_pausing' : null, id);
    }
    control.db.prepare('INSERT INTO receipts VALUES (?, ?, ?)').run(requestId, input, targets[0].id);
    return { groupId };
  });
}

function summaryFor(jobId: string, input: ReviewInput, row: ReviewOutput[number] | undefined, id: number, source?: string) {
  if (!row || !source || input.sources[id] !== source || !Object.hasOwn(reviewLabels, row.verdict)) return;
  return { jobId, modelLabel: input.modelLabel, profile: input.profile, verdict: row.verdict };
}

// Reports and admission checks only need the published summaries.
export function reviewSummaries(db: DatabaseSync, executionId: string, items: Item[] | ReviewInput['sources']) {
  const records = db.prepare("SELECT id,input,output FROM jobs WHERE batch_id=? AND action='review' AND output IS NOT NULL ORDER BY rowid DESC")
    .all(executionId) as JobRecord[];
  const summaries = new Map<number, ReviewSummary[]>();
  if (!records.length) return summaries;
  const sources = Array.isArray(items)
    ? Object.fromEntries(items.map(item => [item.question.question_id, reviewSource(item)])) : items;
  for (const job of records) {
    const input = JSON.parse(job.input) as ReviewInput;
    for (const [key, row] of Object.entries(JSON.parse(job.output!) as ReviewOutput)) {
      const id = Number(key);
      const summary = summaryFor(job.id, input, row, id, sources[id]);
      if (!summary) continue;
      const list = summaries.get(id) ?? [];
      list.push(summary);
      summaries.set(id, list);
    }
  }
  return summaries;
}

// An immutable published review has one optional DSH replay, also identifiable during reset.
export function reviewSessionId(jobId: string, questionId: number, digest: string) {
  const key = datasetDigest(JSON.stringify([jobId, questionId, digest]));
  return 'session-' + [key.slice(0, 8), key.slice(8, 12), key.slice(12, 16), key.slice(16, 20), key.slice(20, 32)].join('-');
}

export function reviewDetail(db: DatabaseSync, executionId: string, item: Item, files: BatchFiles, jobId: string) {
  const id = item.question.question_id;
  const job = db.prepare("SELECT input,output FROM jobs WHERE id=? AND batch_id=? AND action='review' AND output IS NOT NULL")
    .get(jobId, executionId) as Pick<JobRecord, 'input' | 'output'> | undefined;
  if (!job || !uuidPattern.test(jobId)) throw new EvaluationError('not_found', 404);
  const input = JSON.parse(job.input) as ReviewInput;
  const row = (JSON.parse(job.output!) as ReviewOutput)[id];
  const summary = summaryFor(jobId, input, row, id, reviewSource(item));
  if (!summary) throw new EvaluationError('not_found', 404);
  const result = files.json(join(item.directory, 'review-' + jobId + '.json')) as JudgeResult;
  if (row.verdict !== result.verdict || row.digest !== datasetDigest(JSON.stringify(result))) throw new EvaluationError('batch_unavailable');
  const { model } = input;
  return { summary, reason: result.reason, trace: result.trace,
    replay: { id: reviewSessionId(jobId, id, row.digest), provider: model.provider, model: model.name } };
}
