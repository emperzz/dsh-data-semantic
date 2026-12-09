import { lstatSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isRecord, parseJson, readText, scoringQuestions } from '../../semantic-eval/src/bird.ts';
import { outcomeLabels } from '../../semantic-eval/src/report.ts';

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
  const rows = results.map((result: unknown, index) => {
    if (!isRecord(result) || result.question_id !== input.ids[index] ||
        (result.ex !== 0 && result.ex !== 1 && result.ex !== null) || typeof result.status !== 'string' ||
        !Object.hasOwn(outcomeLabels, result.status)) throw new Error('Invalid regrade result');
    return { questionId: input.ids[index], ex: result.ex, status: result.status,
      label: outcomeLabels[result.status as keyof typeof outcomeLabels] };
  });
  return {
    jobId, batchId, rows,
    counts: { planned: rows.length, scorable: rows.filter(({ ex }) => ex !== null).length, correct: rows.filter(({ ex }) => ex === 1).length },
  };
}
