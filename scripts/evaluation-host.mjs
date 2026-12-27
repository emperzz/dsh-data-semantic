import { randomUUID } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkEvaluationHome, runtime } from '../packages/semantic-plugin/src/evaluation-environment.ts';
import { acquireHost } from './evaluation.mjs';
import { recoverBeforeStartup } from './evaluation-reset-storage.mjs';
import { runWorkbench } from './dev.mjs';

const home = process.cwd();
const dataset = checkEvaluationHome(home);
const lock = acquireHost(home, 1000);
if (!lock) throw new Error('评测环境已启动，请使用原地址或先停止实例。');
process.once('exit', () => lock.close());
recoverBeforeStartup(home);
const id = randomUUID();
function publish(port) {
  const pending = join(home, '.running-' + id);
  writeFileSync(pending, JSON.stringify({ id, port }), { flag: 'wx', mode: 0o600 });
  renameSync(pending, join(home, '.running'));
}
runtime.semanticEvaluation = { id };
publish(0);
console.log(dataset, '评测环境', home);
await runWorkbench(true);
// runCli resolves after the locked DSH startup audit. A listener without
// the evaluation plugin must never be offered as a working environment.
if (!runtime.semanticEvaluation.port) throw new Error('工作台未加载，无法进入。');
publish(runtime.semanticEvaluation.port);
