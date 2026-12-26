import { access, readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { workerData } from 'node:worker_threads';
import { serveEvaluationWorker } from '../../packages/semantic-plugin/src/evaluation-worker-runtime.ts';
import { createBatch, regradeBatch } from '../../packages/semantic-eval/src/batch.ts';
import { scoreAnswer } from '../../packages/semantic-eval/src/single.ts';

const { root } = workerData;
const exists = (name) => access(join(root, name)).then(() => true, () => false);
serveEvaluationWorker({
  prepareBatch: async options => {
    if (await exists('exit-before-prepare')) {
      await writeFile(join(root, 'prep-exited'), '');
      process.exit(81);
    }
    return createBatch(options);
  },
  image: async () => {
    if (await exists('exit-before-prepare')) {
      // The same image is checked at preflight and confirmation. Exit only after admission.
      const db = new DatabaseSync(join(root, 'control.sqlite'), { readOnly: true });
      const preparing = db.prepare("SELECT 1 FROM jobs WHERE action='add-execution' AND state='running'").get();
      db.close();
      if (preparing) {
        await writeFile(join(root, 'prep-exited'), '');
        process.exit(81);
      }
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
  recoverContainer: async () => !await exists('cannot-retire'),
  identifyContainer: async (image) => {
    if (await exists('exit-during-answer')) {
      void (async () => {
        for (let i = 0; i < 200 && !await exists('entered-37'); i++) await setTimeout(25);
        if (await exists('entered-37')) process.exit(84);
      })();
    }
    return { name: 'fixture', token: crypto.randomUUID(), image, target: { args: [], daemon: 'fixture' } };
  },
  regrade: async (...args) => {
    if (await exists('hold-regrade')) {
      for (let i = 0; i < 250 && !await exists('release-regrade'); i++) await setTimeout(25);
    }
    return regradeBatch(...args);
  },
});
