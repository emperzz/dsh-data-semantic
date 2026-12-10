import { appendFile, access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { workerData } from 'node:worker_threads';
import { serveEvaluationWorker } from '../../packages/semantic-plugin/src/evaluation-worker-runtime.ts';
import { regradeBatch } from '../../packages/semantic-eval/src/batch.ts';
import { scoreAnswer } from '../../packages/semantic-eval/src/single.ts';

const { root } = workerData;
process.env.BIRD_TEST_EVALUATION_KEY = 'synthetic-only';
const exists = (name) => access(join(root, name)).then(() => true, () => false);
serveEvaluationWorker({
  image: async () => {
    if (await exists('exit-before-prepare')) {
      await writeFile(join(root, 'prep-exited'), '');
      process.exit(81);
    }
    if (await exists('image-unavailable')) throw new Error('Synthetic image unavailable');
    return { tag: 'fixture-image', id: 'sha256:' + 'a'.repeat(64) };
  },
  score: async (...args) => {
    if (await exists('exit-before-score')) {
      await writeFile(join(root, 'score-exited'), '');
      process.exit(83);
    }
    const result = await scoreAnswer(...args);
    if (await exists('null-score')) {
      const file = join(args[0], 'results.json');
      const [scored] = JSON.parse(await readFile(file, 'utf8'));
      await writeFile(file, JSON.stringify([{ ...scored, ex: null, status: 'infrastructure_error',
        stage: 'infrastructure', message: 'Synthetic scoring failure' }]));
    }
    if (await exists('exit-after-score') && !await readFile(join(root, 'exit-after-score'), 'utf8')) process.exit(82);
    return result;
  },
  recoverContainer: async () => true,
  identifyContainer: async (image) => ({ name: 'fixture', token: 'fixture', image, target: { args: [], daemon: 'fixture' } }),
  regrade: async (...args) => {
    if (await exists('hold-regrade')) {
      for (let i = 0; i < 250 && !await exists('release-regrade'); i++) await setTimeout(25);
    }
    return regradeBatch(...args);
  },
  answer: async ({ paths, question }) => {
    const id = question.endsWith('37') ? 37 : 1;
    await appendFile(join(root, 'entered-' + id), '1');
    if (await exists('hold-' + id)) {
      for (let i = 0; i < 250 && !await exists('release-' + id); i++) await setTimeout(25);
    }
    if (await exists('failure-' + id)) return { status: 'model_error', code: 'model_http_429', evidence: {} };
    if (await exists('invalid-submission-' + id)) return { status: 'completed', text: 'Invalid final submission', evidence: {} };
    const wrong = await exists('wrong-database-' + id);
    const database = paths.find(({ path }) => path.startsWith(id === 37 && !wrong ? 'db0/' : 'db1/'));
    const args = { database_id: database.id, sql: 'SELECT value FROM sample' };
    return { status: 'completed', text: JSON.stringify(args), submission: args, evidence: {
      tool_calls: [{ name: 'query_sqlite', call_id: 'synthetic', status: 'completed', arguments: args }],
    } };
  },
});
