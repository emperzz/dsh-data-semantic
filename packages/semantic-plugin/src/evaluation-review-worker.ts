import { join } from 'node:path';
import type { MessagePort } from 'node:worker_threads';
import { publishText } from 'dsh-semantic-core';
import { batchSnapshotDirectory, datasetDigest, readItem } from '../../semantic-eval/src/batch.ts';
import { readSharedSnapshot } from '../../semantic-eval/src/snapshot.ts';
import { outcomeLabels } from '../../semantic-eval/src/report.ts';
import { checkedExecution, expectedGrades, managedParentPlan, registeredFiles } from './evaluation-host.ts';
import { EvaluationError, type EvaluationControl, type JobRecord } from './evaluation-control.ts';
import type { EvaluationRounds } from './evaluation-rounds.ts';
import { requestReview } from './evaluation-answer-rpc.ts';
import { judgeVersion, type JudgeResult } from './evaluation-judge.ts';
import { reviewSummaries, reviewSource, type ReviewInput, type ReviewOutput, type ReviewRequest } from './evaluation-reviews.ts';

function source(control: EvaluationControl, rounds: EvaluationRounds, batchId: string, executionId: string) {
  const link = control.execution(executionId);
  const managed = control.batch(batchId);
  if (!managed || link?.batch_id !== batchId) throw new EvaluationError('unverified_execution');
  const parentPath = join(control.root, 'batches', batchId);
  if (link.original !== parentPath || link.source_digest !== managed.frozen_digest) throw new EvaluationError('unverified_execution');
  const roundId = rounds.roundId(batchId);
  const parent = managedParentPlan({ id: batchId, managed, path: parentPath, roundId, label: managed.label }, rounds);
  const entry = { path: join(control.root, 'batches', executionId), managed: control.batch(executionId), link };
  const items = new Map<number, ReturnType<typeof readItem>>();
  const expected = roundId ? expectedGrades(rounds.allocation(roundId)).get(executionId) : undefined;
  const plan = checkedExecution(entry, parent, entry.managed?.state, expected, item => {
    if (item.state === 'graded' || item.result?.status === 'reference_sql_error') items.set(item.question.question_id, item);
  });
  return { items, entry, plan };
}

export function enqueueReviews(control: EvaluationControl, rounds: EvaluationRounds, request: ReviewRequest) {
  const { requestId: groupId, receipt, model, modelLabel } = request;
  const profile = datasetDigest(JSON.stringify([judgeVersion, model]));
  const createdAt = new Date().toISOString();
  const inputs = request.targets.map(({ batchId, executionId, questionIds }) => {
    const { items } = source(control, rounds, batchId, executionId);
    const sources: Record<number, string> = {};
    for (const id of questionIds) {
      const item = items.get(id);
      if (!item) throw new EvaluationError('invalid_source');
      sources[id] = reviewSource(item);
    }
    return { executionId, data: { batchId, groupId, createdAt, profile, model, modelLabel, version: judgeVersion, sources } satisfies ReviewInput };
  });
  return control.transaction(() => {
    if (!control.receiptId(groupId, receipt)) {
      for (const [index, { executionId, data }] of inputs.entries()) {
        if (control.db.prepare("SELECT 1 FROM jobs WHERE action='review' AND batch_id=? AND state IN ('running','queued')").get(executionId)) {
          throw new EvaluationError('conflict', 409);
        }
        if (request.onlyMissing && reviewSummaries(control.db, executionId, data.sources).size) {
          throw new EvaluationError('review_stale', 409);
        }
        control.insertJob(executionId, 'review', data, index ? undefined : { requestId: groupId, input: receipt });
      }
    }
    return { groupId };
  });
}

export async function runReview(control: EvaluationControl, rounds: EvaluationRounds, job: JobRecord,
  port: MessagePort, stopping: () => boolean, concurrency: () => number) {
  const output: ReviewOutput = JSON.parse(job.output ?? '{}');
  try {
    const input = JSON.parse(job.input) as ReviewInput;
    if (input.version !== judgeVersion) throw new EvaluationError('runtime_mismatch');
    const { plan, items, entry } = source(control, rounds, input.batchId, job.batch_id);
    const files = registeredFiles(entry);
    const dbRoot = batchSnapshotDirectory(entry.path, plan);
    const { verifyStable } = await readSharedSnapshot(dbRoot, plan.snapshot).catch(() => { throw new EvaluationError('snapshot_mismatch'); });
    const pending = plan.questions.map(q => q.question_id).filter(id => input.sources[id] && !output[id]);
    let failure: unknown;
    function paused() {
      return control.db.prepare('SELECT reason FROM jobs WHERE id=?').get(job.id)?.reason === 'review_pausing';
    }
    async function one(id: number) {
      const item = items.get(id);
      if (!item) throw new EvaluationError('invalid_source');
      const { question, directory } = item;
      const guard = files.guardDirectory!(directory);
      function verify() {
        guard();
        verifyStable();
        if (reviewSource(readItem(entry.path, question, files, true)) !== input.sources[id]) throw new EvaluationError('invalid_source');
      }
      verify();
      const prediction = item.answer?.scoring_submission;
      const submitted = item.answer?.submission;
      const result = item.result!;
      let review: JudgeResult;
      if (['wrong_database', 'abstained', 'unknown_database', 'invalid_submission', 'missing_submission'].includes(result.status)) {
        review = { verdict: 'incorrect', reason: outcomeLabels[result.status], trace: [] };
      } else {
        const target = plan.snapshot.find(db => db.db_id === question.db_id);
        if (!target || !prediction || !('sql' in prediction) || !submitted || !('sql' in submitted) ||
            submitted.sql !== prediction.sql || prediction.database_id !== target.database_id ||
            result.selected_database_id !== target.database_id) throw new EvaluationError('invalid_source');
        const reply = await requestReview(port, job.id, id, input.model, { question: question.question, evidence: question.evidence,
          database: question.db_id, dbRoot, databaseId: target.database_id, referenceSql: question.SQL, sql: prediction.sql,
          ex: result.ex, birdEx: result.bird_ex ?? null, status: result.status, largeResults: !!question.origin });
        if ('error' in reply) {
          if (reply.error === 'review_failed') return;
          throw new EvaluationError(reply.error);
        }
        review = reply;
      }
      verify();
      const text = JSON.stringify(review);
      publishText(join(directory, 'review-' + job.id + '.json'), text, 'replace');
      output[id] = { verdict: review.verdict, digest: datasetDigest(text) };
      control.db.prepare('UPDATE jobs SET output=? WHERE id=?').run(JSON.stringify(output), job.id);
    }
    async function next() {
      while (pending.length && !failure && !stopping() && !paused()) {
        await one(pending.shift()!);
      }
    }
    await Promise.all(Array.from({ length: concurrency() }, () => next().catch(error => { failure = error; })));
    if (failure) throw failure;
    const complete = Object.keys(output).length === Object.keys(input.sources).length;
    const state = complete ? 'completed' : !pending.length ? 'failed' : paused() ? 'paused' : stopping() ? 'interrupted' : 'failed';
    control.updateJob(job.id, state, state === 'failed' ? 'review_failed' : null, output);
  } catch (error) {
    control.updateJob(job.id, 'failed', error instanceof EvaluationError ? error.code : 'review_failed', output);
  }
}
