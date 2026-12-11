import { lstatSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isRecord, parseJson, readText, scoringQuestions } from '../../semantic-eval/src/bird.ts';
import { outcomeLabels, summarizeBatch } from '../../semantic-eval/src/report.ts';
import type { EvaluationRegrade } from './evaluation-api.ts';

export type RegradeInput = { source: string; ids: number[] };

export function readPublishedRegrade(root: string, jobId: string, batchId: string, input: RegradeInput) {
  const output = join(root, 'regrades', jobId);
  function read(name: string) {
    const path = join(output, name);
    if (!lstatSync(path).isFile() || relative(path, realpathSync.native(path)) !== '') throw new Error('Invalid regrade location');
    return parseJson(readText(path));
  }
  const plan = read('run.json');
  const predictions = read('predictions.json');
  const results = read('results.json');
  if (!isRecord(plan) || plan.format_version !== 1 || plan.regraded_from !== input.source ||
      scoringQuestions(plan.questions).some(({ question_id }, index) => question_id !== input.ids[index]) ||
      (plan.questions as unknown[]).length !== input.ids.length ||
      !isRecord(predictions) || Object.keys(predictions).length !== input.ids.length ||
      !input.ids.every((id) => Object.hasOwn(predictions, id)) ||
      !Array.isArray(results) || results.length !== input.ids.length) throw new Error('Invalid regrade publication');
  const items: Parameters<typeof summarizeBatch>[0] = [];
  const rows = results.map((result: unknown, index): EvaluationRegrade['rows'][number] => {
    if (!isRecord(result) || result.question_id !== input.ids[index] ||
        (result.ex !== 0 && result.ex !== 1 && result.ex !== null) || typeof result.status !== 'string' ||
        !Object.hasOwn(outcomeLabels, result.status)) throw new Error('Invalid regrade result');
    if (typeof result.target_db_id !== 'string' || (typeof result.selected_db_id !== 'string' && result.selected_db_id !== null)) {
      throw new Error('Invalid regrade database identifiers');
    }
    items.push({ state: result.ex === null ? 'infrastructure_failure' : 'graded',
      result: { ex: result.ex, target_db_id: result.target_db_id, selected_db_id: result.selected_db_id } });
    return { questionId: input.ids[index], ex: result.ex, status: result.status,
      label: outcomeLabels[result.status as keyof typeof outcomeLabels] };
  });
  const summary = summarizeBatch(items);
  return { jobId, batchId, rows, summary,
    counts: { planned: summary.planned, scorable: summary.graded, correct: summary.endToEnd.numerator } };
}
