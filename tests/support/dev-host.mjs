import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evaluationEnvironment, createEvaluationHome } from '../../scripts/evaluation.mjs';

// Deliver the same event as Ctrl+C through a pipe, including on Windows where
// ChildProcess.kill('SIGINT') terminates Node without running its handlers.
const shutdown = "process.stdin.resume(); process.stdin.once('end', () => process.emit('SIGINT'));";

export async function hostFixture(t, { dataset } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'semantic-workbench-')));
  const home = dataset ? createEvaluationHome(join(root, dataset)) : root;
  const instances = [];
  t.after(async () => {
    await Promise.allSettled(instances.map((instance) => instance.stop()));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    home,
    start: (port, environment) => {
      const instance = startHost(home, port, environment, Boolean(dataset));
      instances.push(instance);
      return instance;
    },
  };
}

// Changing only SEMANTIC_DSH_HOME would still target the developer's evaluation
// environment. Run copies of the actual launchers against the pinned build.
export async function launcherFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'semantic-launcher-')));
  const formal = join(root, '.dsh');
  const instances = [];
  await mkdir(join(root, 'packages/semantic-plugin/src'), { recursive: true });
  for (const name of ['scripts', 'package.json', 'packages/semantic-plugin/src/evaluation-environment.ts',
    'packages/semantic-plugin/src/evaluation-api.ts', 'packages/semantic-eval/src/maintenance-percent.ts']) {
    await cp(join(import.meta.dirname, '../..', name), join(root, name), { recursive: true });
  }
  await symlink(join(import.meta.dirname, '../../node_modules'), join(root, 'node_modules'), 'junction');
  const cli = await import(pathToFileURL(join(root, 'scripts/evaluation.mjs')).href);
  const home = join(root, '.semantic-evaluations/bird-dev');
  if (cli.defaultEvaluationHome !== home) throw new Error('Invalid isolated default evaluation home');
  t.after(async () => {
    await Promise.allSettled(instances.map(instance => instance.stop()));
    await cli.stopEvaluation();
    await cli.stopEvaluation(join(root, '.semantic-evaluations/kaggledbqa'));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { root, formal, home, cli, start(environment) {
    const instance = startHost(formal, 0, environment, false, root);
    instances.push(instance);
    return instance;
  } };
}

export function startHost(home, port = 0, environment = {}, isEvaluation = false, checkout) {
  const env = isEvaluation ? evaluationEnvironment(home) : { ...process.env, SEMANTIC_DSH_HOME: home };
  if (!isEvaluation) for (const name of Object.keys(env)) {
    if (/^(DEEPSEEK_|OPENAI_|ANTHROPIC_|GEMINI_|DSH_)|_API_KEY$|^SEMANTIC_(CATALOG_ROOT|EVAL_CONFIG)$/iu.test(name)) delete env[name];
  }
  Object.assign(env, environment);

  const child = spawn(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(shutdown)}`,
    isEvaluation ? join(import.meta.dirname, '../../scripts/evaluation-host.mjs') : 'scripts/dev.mjs', '--port', String(port),
  ], { env, cwd: isEvaluation ? home : checkout, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, output: output.replace(/\?[^\s]+/gu, '?[redacted]') }));
  });
  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\S*)\r?\n/u.exec(output);
      if (match) resolve(new URL(match[1]));
    });
    child.stderr.on('data', (chunk) => { output += chunk; });
    exited.then(({ code, output }) => reject(new Error(`DSH exited (${code})\n${output}`)), reject);
  });
  // The port-conflict test intentionally observes an exit without readiness.
  ready.catch(() => {});

  return {
    ready,
    exited,
    interrupt: () => { child.kill('SIGKILL'); return exited; },
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) child.stdin.end();
      const fallback = setTimeout(() => child.kill(), 12_000);
      try { return await exited; } finally { clearTimeout(fallback); }
    },
  };
}
