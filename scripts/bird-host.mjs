import { randomUUID } from 'node:crypto';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkBirdHome } from '../packages/semantic-plugin/src/evaluation-environment.ts';
import { acquireHost } from './bird.mjs';
import { runWorkbench } from './dev.mjs';

const home = process.cwd();
checkBirdHome(home);
const lock = acquireHost(home);
if (!lock) throw new Error('BIRD Dev 评测环境已启动，请使用原地址或先停止实例。');
const id = randomUUID();
const running = join(home, '.running');
writeFileSync(running, id);
const stop = join(home, '.stop-' + id);
const watcher = setInterval(() => {
  if (existsSync(stop) && process.listenerCount('SIGINT')) {
    clearInterval(watcher);
    unlinkSync(stop);
    process.emit('SIGINT');
  }
}, 250);
watcher.unref();
process.once('exit', () => lock.close());
console.log('BIRD Dev 评测环境', home);
await runWorkbench(true);
