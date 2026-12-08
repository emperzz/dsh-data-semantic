import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadDataset, readText } from './bird.ts';
import { answerInContainer } from './container.ts';
import { modelConfig } from './model-gateway.ts';
import { discoverDatabases, regradeRun, scoreRun, showResult, writeJson } from './run.ts';
import { runSingleQuestion } from './single.ts';

const options = {
  prepare: ['dataset', 'out'],
  databases: ['db-root'],
  score: ['dataset', 'db-root', 'predictions', 'run'],
  answer: ['dataset', 'db-root', 'question-id', 'run', 'model-protocol', 'model', 'model-url'],
  show: ['run', 'question-id'],
  regrade: ['from', 'run'],
} as const;
const credentialOptions = ['credentials-file', 'credential-ref'] as const;

async function main(command: string | undefined, args: string[]) {
  if (command === undefined || command === '--help' || command === '-h') {
    const commands = Object.entries(options).map(([name, keys]) => `  ${name} ${keys.map((key) => `--${key} <值>`).join(' ')}` +
      (name === 'answer' ? ` ${credentialOptions.map((key) => `[--${key} <值>]`).join(' ')}` : ''));
    process.stdout.write(['用法：node packages/semantic-eval/src/cli.ts <命令> [参数]', ...commands, ''].join('\n'));
    return;
  }
  if (!Object.hasOwn(options, command)) throw new Error(`未知命令 ${JSON.stringify(command)}。请运行 --help。`);
  const keys = options[command as keyof typeof options];
  const accepted = command === 'answer' ? [...keys, ...credentialOptions] : keys;
  const { values } = parseArgs({ args, options: Object.fromEntries(accepted.map((key) => [key, { type: 'string' as const }])) });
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
    case 'answer': {
      const model = modelConfig(required('model-protocol'), required('model'), required('model-url'), values['credentials-file'], values['credential-ref']);
      const ordinaryHome = process.env.DSH_HOME || join(homedir(), '.dsh');
      result = await runSingleQuestion({ dataset: required('dataset'), dbRoot: required('db-root'), run: required('run'),
        questionId: required('question-id'), ordinaryHome }, (input) => answerInContainer(input, model));
      if (result.status === 'host_error' || result.status === 'model_error') process.exitCode = 1;
      break;
    }
    case 'show':
      result = showResult(required('run'), required('question-id'));
      break;
    case 'regrade':
      result = await regradeRun(required('from'), required('run'));
      break;
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

try {
  await main(process.argv[2], process.argv.slice(3));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
