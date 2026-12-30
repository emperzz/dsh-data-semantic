import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { defaultMaintenancePercent } from '../packages/semantic-eval/src/maintenance-percent.ts';
import { evaluationControlPath, evaluationNonce, datasetLabels, isDatasetId } from '../packages/semantic-plugin/src/evaluation-api.ts';
import { checkEvaluationHome, checkLocalPath, marker, workspace } from '../packages/semantic-plugin/src/evaluation-environment.ts';

const root = realpathSync.native(join(import.meta.dirname, '..'));
const parent = join(root, '.semantic-evaluations');
function datasetHome(dataset) {
  if (!isDatasetId(dataset)) throw new Error('不支持的评测数据集。');
  return join(parent, dataset);
}
const defaultDataset = 'bird-dev';
export const defaultEvaluationHome = datasetHome(defaultDataset);

export function createEvaluationHome(home = defaultEvaluationHome) {
  if (!isDatasetId(basename(home))) throw new Error('评测实例目录与登记身份不符。');
  if (dirname(home) === parent) {
    checkLocalPath(parent);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
  }
  // An existing unmarked directory is never adopted, even when empty.
  try {
    mkdirSync(home, { mode: 0o700 });
    // A missing record on reopen means lost history, never a fresh split.
    writeFileSync(join(home, 'semantic-maintenance.json'), JSON.stringify({
      revision: randomUUID(), percent: defaultMaintenancePercent, exposed: [],
    }), { flag: 'wx' });
    writeFileSync(join(home, marker), JSON.stringify({ dataset: basename(home), home }), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  checkEvaluationHome(home);
  mkdirSync(join(home, workspace), { recursive: true });
  mkdirSync(join(home, 'tmp'), { recursive: true, mode: 0o700 });
  return home;
}

// Only OS launch dependencies cross the process boundary. DSH also reads
// cwd/.env, so launch from the private home, never from the checkout.
export function evaluationEnvironment(home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(path|pathext|systemroot|windir|comspec|lang|lc_all|tz|systemdrive|programfiles|programdata)$/iu.test(name)));
  const temp = join(home, 'tmp');
  return { ...env, HOME: home, USERPROFILE: home, DSH_HOME: home, TEMP: temp, TMP: temp, TMPDIR: temp };
}

export function startEvaluation(port = '0', stdio = 'inherit', detached = false, dataset = defaultDataset) {
  const home = createEvaluationHome(datasetHome(dataset));
  return spawn(process.execPath, [join(import.meta.dirname, 'evaluation-host.mjs'), '--port', String(port)], {
    cwd: home, env: evaluationEnvironment(home), stdio, detached, windowsHide: true,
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
  return Object.assign(new Error(message), { code: 'EVAL_LAUNCH' });
}
const unverified = () => failure('无法确认评测实例身份或操作凭据，请核对实例后刷新重试。');
const timeout = () => Object.assign(failure('评测控制响应超时，操作结果尚未确认。请稍等后刷新状态，再决定是否重试。'), { timeout: true });

function current(home) {
  if (dirname(home) === parent) checkLocalPath(parent);
  checkLocalPath(home);
  if (!existsSync(home)) return;
  checkEvaluationHome(home);
  if (!existsSync(join(home, '.host.sqlite'))) return;
  const lock = acquireHost(home);
  if (lock) { lock.close(); return; } // A stale marker alone never identifies a process.
  try {
    const path = join(home, '.running');
    const { id, port } = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof id !== 'string' || !evaluationNonce.test(id) || !Number.isInteger(port) || port < 0 || port > 65535 ||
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
  const signal = AbortSignal.timeout(3000);
  const deadline = performance.now() + 3000;
  try {
    const response = await new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, path: evaluationControlPath, method: 'POST', agent: false,
        headers: { 'x-evaluation-instance': id, 'x-evaluation-action': action, 'x-evaluation-challenge': challenge },
        signal,
      }, res => { res.resume(); resolve(res); });
      req.on('error', reject);
      req.end();
    });
    if (signal.aborted || performance.now() >= deadline) throw timeout();
    if (response.headers['x-evaluation-instance'] !== id || (proof && existsSync(proof))) throw unverified();
    if (action !== 'stop') {
      const live = current(home);
      if (live?.id !== id || live.port !== port) throw unverified();
    }
    if (response.statusCode === 409) throw failure('当前有知识写入、评测作业或请求正在处理，请先暂停答题或等待完成，再停止环境。');
    if (response.statusCode !== 204) throw unverified();
    if (action === 'enter') {
      const ticket = response.headers['x-evaluation-ticket'];
      if (typeof ticket !== 'string' || !evaluationNonce.test(ticket)) throw unverified();
      return { port, ticket };
    }
  } catch (error) {
    if (error.code === 'EVAL_LAUNCH') throw error;
    if (signal.aborted || error.code === 'ETIMEDOUT') throw timeout();
    if (['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'EHOSTUNREACH'].includes(error.code)) {
      throw failure('无法连接评测实例，请检查本机服务后刷新重试。');
    }
    throw unverified();
  } finally {
    if (proof) rmSync(proof, { force: true });
  }
}

export async function stopEvaluation(home = defaultEvaluationHome, revision) {
  const instance = current(home);
  if (!instance) return;
  if (!instance.port || (revision && instance.id !== revision)) throw unverified();
  await contact(home, instance, 'stop');
  for (let i = 0; i < 150; i++) {
    await delay(100);
    if (current(home)?.id !== instance.id) return;
  }
  throw timeout();
}

async function ensureRunning(dataset, home) {
  const found = current(home);
  if (found?.port) return found;
  let exited = false;
  if (!found) {
    const child = startEvaluation('0', 'ignore', true, dataset);
    child.once('error', () => { exited = true; });
    child.once('exit', () => { exited = true; });
    child.unref();
  }
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await delay(150);
    const instance = current(home);
    if (instance?.port) return instance;
    if (!instance && (exited || found)) throw failure(datasetLabels[dataset] + ' 启动失败，请检查构建、实例配置和目录权限后重试。');
  }
  throw failure(datasetLabels[dataset] + ' 启动超时，请刷新状态。若仍不可用，请从命令行检查实例。');
}

const instances = Object.fromEntries(Object.keys(datasetLabels).map(id => [id, { home: datasetHome(id) }]));
export const launcher = {
  datasets: join(parent, 'datasets'),
  async reset(dataset, scope, operation) {
    const state = instances[dataset];
    const { home } = state;
    if (state.startup || state.stopping || state.resetting) throw failure('评测环境忙，请稍后重试。');
    checkLocalPath(parent);
    checkLocalPath(home);
    if (!existsSync(home)) throw failure('尚未创建评测环境，无需初始化。');
    checkEvaluationHome(home);
    const lock = acquireHost(home);
    if (!lock) throw failure('请先暂停答题并停止评测环境。');
    state.resetting = true;
    try {
      const { resetEnvironment } = await import('./evaluation-reset.mjs');
      return await resetEnvironment(home, scope, operation);
    } finally {
      state.resetting = false;
      lock.close();
    }
  },
  async status(dataset) {
    const { home, startup, stopping } = instances[dataset];
    if (instances[dataset].resetting) return { state: 'stopped' };
    if (stopping) return { state: 'stopping' };
    if (startup) return { state: 'starting' };
    const instance = current(home);
    if (!instance) return { state: 'stopped' };
    if (!instance.port) return { state: 'starting' };
    await contact(home, instance);
    return { state: 'running', revision: instance.id };
  },
  async enter(dataset) {
    const state = instances[dataset];
    if (state.resetting) throw failure('正在检查或初始化评测环境，请稍后重试。');
    const { home } = state;
    if (state.stopping) throw failure('评测环境正在停止，请稍后重试。');
    state.startup ??= ensureRunning(dataset, home).finally(() => { state.startup = undefined; });
    return contact(home, await state.startup, 'enter');
  },
  async stop(dataset, revision) {
    const state = instances[dataset];
    if (state.resetting) throw failure('正在检查或初始化评测环境，请稍后重试。');
    if (state.startup) throw failure('评测环境正在启动，请刷新后重试。');
    if (state.stopping) throw failure('评测环境正在停止，请稍后刷新状态。');
    state.stopping = stopEvaluation(state.home, revision).finally(() => { state.stopping = undefined; });
    return state.stopping;
  },
};

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string' }, dataset: { type: 'string', default: defaultDataset } } });
  const [command = 'start'] = positionals;
  if (positionals.length > 1 || !['start', 'create', 'stop'].includes(command)) {
    throw new Error('用法 npm run eval -- create|start|stop [--dataset bird-dev|kaggledbqa] [--port 0]');
  }
  const home = datasetHome(values.dataset);
  if (command === 'stop') await stopEvaluation(home);
  else if (command === 'create') console.log(datasetLabels[values.dataset], createEvaluationHome(home));
  else {
    const child = startEvaluation(values.port, 'inherit', false, values.dataset);
    child.on('exit', code => { process.exitCode = code ?? 1; });
  }
}

if (import.meta.main) main().catch(error => {
  console.error('[评测环境]', error.message);
  process.exitCode = 1;
});
