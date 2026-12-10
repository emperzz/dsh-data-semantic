import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { isBatch, regradeBatch } from './batch.ts';
import { loadDataset, readText } from './bird.ts';
import { exportDashboard } from './dashboard.ts';
import { discoverDatabases, regradeRun, scoreRun, showResult, writeJson } from './run.ts';

const options = {
  prepare: ['dataset', 'out'],
  databases: ['db-root'],
  score: ['dataset', 'db-root', 'predictions', 'run'],
  'batch-dashboard': ['run', 'out'],
  show: ['run', 'question-id'],
  regrade: ['from', 'run'],
} as const;
async function main(command: string | undefined, args: string[]) {
  if (command === undefined || command === '--help' || command === '-h') {
    const commands = Object.entries(options).map(([name, keys]) => `  ${name} ${keys.map((key) => `--${key} <值>`).join(' ')}`);
    process.stdout.write(['用法：node packages/semantic-eval/src/cli.ts <命令> [参数]', ...commands, ''].join('\n'));
    return;
  }
  if (!Object.hasOwn(options, command)) throw new Error(`未知命令 ${JSON.stringify(command)}。请运行 --help。`);
  const keys = options[command as keyof typeof options];
  const { values } = parseArgs({ args, options: Object.fromEntries(keys.map((key) => [key, { type: 'string' as const }])) });
  function required(key: typeof keys[number]): string {
    const value = values[key];
    if (!value || !value.trim()) throw new Error(`缺少 --${key}。`);
    return value;
  }
  let result;
  switch (command) {
    case 'prepare':
      writeJson(required('out'), loadDataset(required('dataset')).prompts);
      return;
    case 'databases':
      result = await discoverDatabases(required('db-root'));
      break;
    case 'score': {
      const run = required('run');
      const { questions } = loadDataset(required('dataset'));
      const predictions = readText(required('predictions'));
      const discovery = await discoverDatabases(required('db-root'));
      result = await scoreRun(run, { ...discovery, questions }, predictions);
      break;
    }
    case 'batch-dashboard':
      result = exportDashboard(required('run'), required('out'));
      break;
    case 'show': {
      const run = required('run');
      const id = required('question-id');
      result = showResult(isBatch(run) && /^(?:0|[1-9][0-9]*)$/u.test(id) && Number.isSafeInteger(Number(id))
        ? join(run, 'questions', id, 'score') : run, id);
      break;
    }
    case 'regrade': {
      const from = required('from');
      result = await (isBatch(from) ? regradeBatch : regradeRun)(from, required('run'));
      break;
    }
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

try {
  await main(process.argv[2], process.argv.slice(3));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
