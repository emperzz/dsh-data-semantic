import { lstatSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { publishRegradeCorrections, type correctionBaseline } from '../../semantic-eval/src/batch.ts';
import { isRecord, parseJson, readText, scoringQuestions } from '../../semantic-eval/src/bird.ts';
import { outcomeLabels, summarizeBatch } from '../../semantic-eval/src/report.ts';
import { birdScorer, scorer, type ScoreResult, type ScoringVersion } from '../../semantic-eval/src/run.ts';
import type { EvaluationRegrade } from './evaluation-api.ts';
import type { EvaluationControl, JobRecord } from './evaluation-control.ts';

export type RegradeInput = {
  source: string; ids: number[]; scoring?: ScoringVersion; corrections?: ReturnType<typeof correctionBaseline>;
};

export function finishPublishedRegrade(control: EvaluationControl, job: JobRecord) {
  const input = JSON.parse(job.input) as RegradeInput;
  const original = input.corrections;
  const apply = original ? (results: ScoreResult[]) => publishRegradeCorrections(input.source, results, original, job.id) : undefined;
  const { counts } = readPublishedRegrade(control.root, job.id, job.batch_id, input, apply);
  control.updateJob(job.id, 'completed', null, counts);
}

export function readPublishedRegrade(root: string, jobId: string, batchId: string, input: RegradeInput,
  applyCorrections?: (results: ScoreResult[]) => void) {
  const output = join(root, 'regrades', jobId);
  function read(name: string) {
    const path = join(output, name);
    if (!lstatSync(path).isFile() || relative(path, realpathSync.native(path)) !== '') throw new Error('Invalid regrade location');
    return parseJson(readText(path));
  }
  const plan = read('run.json');
  const predictions = read('predictions.json');
  const results = read('results.json');
  const scoring = input.scoring ?? birdScorer.version;
  if (!isRecord(plan) || plan.format_version !== 1 || plan.regraded_from !== input.source ||
      !isRecord(plan.scorer) || plan.scorer.version !== scoring ||
      scoringQuestions(plan.questions).some(({ question_id }, index) => question_id !== input.ids[index]) ||
      (plan.questions as unknown[]).length !== input.ids.length ||
      !isRecord(predictions) || Object.keys(predictions).length !== input.ids.length ||
      !input.ids.every((id) => Object.hasOwn(predictions, id)) ||
      !Array.isArray(results) || results.length !== input.ids.length) throw new Error('Invalid regrade publication');
  const items: Parameters<typeof summarizeBatch>[0] = [];
  const rows = results.map((result: unknown, index): EvaluationRegrade['rows'][number] => {
    if (!isRecord(result) || result.question_id !== input.ids[index] || result.scorer_version !== scoring ||
        (result.ex !== 0 && result.ex !== 1 && result.ex !== null) || typeof result.status !== 'string' ||
        !Object.hasOwn(outcomeLabels, result.status)) throw new Error('Invalid regrade result');
    const birdEx = scoring === scorer.version ? result.bird_ex : result.ex;
    if (birdEx !== null && birdEx !== 0 && birdEx !== 1) throw new Error('Invalid BIRD EX');
    if (typeof result.target_db_id !== 'string' || (typeof result.selected_db_id !== 'string' && result.selected_db_id !== null)) {
      throw new Error('Invalid regrade database identifiers');
    }
    items.push({ state: result.ex === null ? 'infrastructure_failure' : 'graded',
      result: { ex: result.ex, target_db_id: result.target_db_id, selected_db_id: result.selected_db_id } });
    return { questionId: input.ids[index], ex: result.ex, birdEx, scorerVersion: scoring, status: result.status,
      label: outcomeLabels[result.status as keyof typeof outcomeLabels] };
  });
  applyCorrections?.(results as ScoreResult[]);
  const summary = summarizeBatch(items);
  return { jobId, batchId, rows, summary,
    counts: { planned: summary.planned, scorable: summary.graded, correct: summary.endToEnd.numerator } };
}
