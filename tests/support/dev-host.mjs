import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Deliver the same event as Ctrl+C through a pipe, including on Windows where
// ChildProcess.kill('SIGINT') terminates Node without running its handlers.
const shutdown = "process.stdin.resume(); process.stdin.once('end', () => process.emit('SIGINT'));";

export async function hostFixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'semantic-workbench-'));
  const instances = [];
  t.after(async () => {
    await Promise.allSettled(instances.map((instance) => instance.stop()));
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    home,
    start: (port, environment, options) => {
      const instance = startHost(home, port, environment, options);
      instances.push(instance);
      return instance;
    },
  };
}

export function startHost(home, port = 0, environment = {}, options = {}) {
  const env = { ...process.env, SEMANTIC_DSH_HOME: home };
  for (const name of Object.keys(env)) {
    if (/^(DEEPSEEK_|OPENAI_|ANTHROPIC_|GEMINI_|DSH_)|_API_KEY$|^SEMANTIC_CATALOG_ROOT$/iu.test(name)) delete env[name];
  }
  Object.assign(env, environment);

  const child = spawn(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(shutdown)}`,
    'scripts/dev.mjs', '--port', String(port),
    ...(options.profile ? ['--profile', options.profile] : []),
  ], { env, stdio: ['pipe', 'pipe', 'pipe'] });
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
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) child.stdin.end();
      const fallback = setTimeout(() => child.kill(), 12_000);
      try { return await exited; } finally { clearTimeout(fallback); }
    },
  };
}
