import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { birdControlPath, birdNonce } from '../packages/semantic-plugin/src/evaluation-api.ts';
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

export function startBird(port = '0', stdio = 'inherit', detached = false) {
  const home = createBirdHome();
  return spawn(process.execPath, [join(import.meta.dirname, 'bird-host.mjs'), '--port', String(port)], {
    cwd: home, env: birdEnvironment(home), stdio, detached, windowsHide: true,
  });
}

// SQLite releases the lock even after a crash. Never send a signal to a
// saved PID, which may already belong to an unrelated process.
export function acquireHost(home, timeout = 0) {
  const lock = new DatabaseSync(join(home, '.host.sqlite'), { timeout });
  try {
    lock.exec('BEGIN EXCLUSIVE');
    return lock;
  } catch (error) {
    lock.close();
    if (error.errcode === 5) return;
    throw error;
  }
}

// Only these fixed diagnostics may cross the workbench API.
function failure(message) {
  return Object.assign(new Error(message), { code: 'BIRD_LAUNCH' });
}
const unverified = () => failure('无法确认评测进程身份，请刷新重试。若旧版实例仍在运行，请先从原终端退出。');

function current(home) {
  if (home === birdHome) checkLocalPath(parent);
  checkLocalPath(home);
  if (!existsSync(home)) return;
  checkBirdHome(home);
  if (!existsSync(join(home, '.host.sqlite'))) return;
  const lock = acquireHost(home);
  if (lock) { lock.close(); return; } // A stale marker alone never identifies a process.
  try {
    const path = join(home, '.running');
    const { id, port } = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof id !== 'string' || !birdNonce.test(id) || !Number.isInteger(port) || port < 0 || port > 65535 ||
        (!port && Date.now() - statSync(path).mtimeMs > 60_000)) throw unverified();
    return { id, port };
  } catch { throw unverified(); }
}

// No cookies, proxy, redirect, credentials or caller-provided URL. The target
// must consume a fresh, operation-specific file in this very home to act.
async function contact(home, { id, port }, action = 'status') {
  const challenge = randomUUID();
  const proof = action === 'status' ? undefined : join(home, '.' + action + '-' + id + '-' + challenge);
  if (proof) writeFileSync(proof, '', { mode: 0o600, flag: 'wx' });
  try {
    const response = await new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, path: birdControlPath, method: 'POST', agent: false,
        headers: { 'x-bird-instance': id, 'x-bird-action': action, 'x-bird-challenge': challenge },
        signal: AbortSignal.timeout(3000),
      }, res => { res.resume(); resolve(res); });
      req.on('error', reject);
      req.end();
    });
    if (response.headers['x-bird-instance'] !== id || (proof && existsSync(proof))) throw unverified();
    if (response.statusCode === 409) throw failure('当前有评测作业或请求正在处理，请先暂停答题或等待完成，再停止环境。');
    if (response.statusCode !== 204) throw unverified();
    if (action === 'enter') {
      const ticket = response.headers['x-bird-ticket'];
      if (typeof ticket !== 'string' || !birdNonce.test(ticket)) throw unverified();
      return { port, ticket };
    }
  } catch (error) {
    if (error.code === 'BIRD_LAUNCH') throw error;
    throw unverified();
  } finally {
    if (proof) rmSync(proof, { force: true });
  }
}

export async function stopBird(home = birdHome, revision) {
  const instance = current(home);
  if (!instance) return;
  if (!instance.port || (revision && instance.id !== revision)) throw unverified();
  await contact(home, instance, 'stop');
  for (let i = 0; i < 150; i++) {
    await delay(100);
    if (current(home)?.id !== instance.id) return;
  }
  throw failure('等待评测实例停止超时，请刷新状态后重试。');
}

let startup;
let stopping;

async function ensureRunning() {
  const found = current(birdHome);
  if (found?.port) return found;
  let exited = false;
  if (!found) {
    const child = startBird('0', 'ignore', true);
    child.once('error', () => { exited = true; });
    child.once('exit', () => { exited = true; });
    child.unref();
  }
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await delay(150);
    const instance = current(birdHome);
    if (instance?.port) return instance;
    if (!instance && (exited || found)) throw failure('BIRD Dev 启动失败，请检查构建、实例配置和目录权限后重试。');
  }
  throw failure('BIRD Dev 启动超时，请刷新状态。若仍不可用，请从命令行检查实例。');
}

export const launcher = {
  datasets: join(parent, 'datasets'),
  async status() {
    if (stopping) return { state: 'stopping' };
    if (startup) return { state: 'starting' };
    const instance = current(birdHome);
    if (!instance) return { state: 'stopped' };
    if (!instance.port) return { state: 'starting' };
    await contact(birdHome, instance);
    return { state: 'running', revision: instance.id };
  },
  async enter() {
    if (stopping) throw failure('评测环境正在停止，请稍后重试。');
    startup ??= ensureRunning().finally(() => { startup = undefined; });
    return contact(birdHome, await startup, 'enter');
  },
  async stop(revision) {
    if (startup) throw failure('评测环境正在启动，请刷新后重试。');
    stopping ??= stopBird(birdHome, revision).finally(() => { stopping = undefined; });
    return stopping;
  },
};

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
