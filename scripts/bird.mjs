import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { checkBirdHome, checkLocalPath, marker, workspace } from '../packages/semantic-plugin/src/evaluation-environment.ts';

const root = realpathSync.native(join(import.meta.dirname, '..'));
const parent = join(root, '.semantic-evaluations');
export const birdHome = join(parent, 'bird-dev');

export function createBirdHome(home = birdHome) {
  if (home === birdHome) {
    checkLocalPath(parent);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
  }
  // An existing unmarked directory is never adopted, even when empty.
  try {
    mkdirSync(home, { mode: 0o700 });
    writeFileSync(join(home, marker), JSON.stringify({ dataset: 'bird-dev', home }), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  checkBirdHome(home);
  mkdirSync(join(home, workspace), { recursive: true });
  mkdirSync(join(home, 'tmp'), { recursive: true, mode: 0o700 });
  return home;
}

// Only OS launch dependencies cross the process boundary. DSH also reads
// cwd/.env, so launch from the private home, never from the checkout.
export function birdEnvironment(home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(path|pathext|systemroot|windir|comspec|lang|lc_all|tz|systemdrive|programfiles|programdata)$/iu.test(name)));
  const temp = join(home, 'tmp');
  return { ...env, HOME: home, USERPROFILE: home, DSH_HOME: home, TEMP: temp, TMP: temp, TMPDIR: temp };
}

export function startBird(port = '0', stdio = 'inherit') {
  const home = createBirdHome();
  return spawn(process.execPath, [join(import.meta.dirname, 'bird-host.mjs'), '--port', String(port)], {
    cwd: home, env: birdEnvironment(home), stdio, windowsHide: true,
  });
}

// SQLite releases the lock even after a crash. Never send a signal to a
// saved PID, which may already belong to an unrelated process.
export function acquireHost(home) {
  const lock = new DatabaseSync(join(home, '.host.sqlite'));
  try {
    lock.exec('BEGIN EXCLUSIVE');
    return lock;
  } catch (error) {
    lock.close();
    if (error.errcode === 5) return;
    throw error;
  }
}

export async function stopBird(home = birdHome) {
  checkBirdHome(home);
  const lock = acquireHost(home);
  if (lock) { lock.close(); return; }
  const instance = readFileSync(join(home, '.running'), 'utf8');
  writeFileSync(join(home, '.stop-' + checkedId(instance)), '', { flag: 'a' });
  for (let i = 0; i < 150; i++) {
    await delay(100);
    const released = acquireHost(home);
    if (released) { released.close(); return; }
  }
  throw new Error('等待评测实例停止超时，请查看原终端。');
}

function checkedId(id) {
  if (!/^[a-f0-9-]{36}$/u.test(id)) throw new Error('评测进程标记无效。');
  return id;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string' } } });
  const [command = 'start'] = positionals;
  if (positionals.length > 1 || !['start', 'create', 'stop'].includes(command)) {
    throw new Error('用法 npm run bird -- create|start|stop [--port 0]');
  }
  if (command === 'stop') await stopBird();
  else if (command === 'create') console.log('BIRD Dev', createBirdHome());
  else {
    const child = startBird(values.port);
    child.on('exit', code => { process.exitCode = code ?? 1; });
  }
}

if (import.meta.main) main().catch(error => {
  console.error('[BIRD Dev]', error.message);
  process.exitCode = 1;
});
