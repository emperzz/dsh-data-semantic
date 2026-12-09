import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { batchRuntime, createBatch, isBatch, regradeBatch, runBatch } from './batch.ts';
import { loadDataset, readText } from './bird.ts';
import { answerInContainer, localAnswerImage } from './container.ts';
import { exportDashboard } from './dashboard.ts';
import { describeModel, modelConfig, type Model } from './model-gateway.ts';
import { discoverDatabases, regradeRun, scoreRun, showResult, writeJson } from './run.ts';
import { runSingleQuestion } from './single.ts';

const options = {
  prepare: ['dataset', 'out'],
  databases: ['db-root'],
  score: ['dataset', 'db-root', 'predictions', 'run'],
  answer: ['dataset', 'db-root', 'question-id', 'run', 'model-protocol', 'model', 'model-url'],
  'batch-create': ['dataset', 'db-root', 'questions', 'run', 'model-protocol', 'model', 'model-url'],
  'batch-run': ['run'],
  'batch-dashboard': ['run', 'out'],
  show: ['run', 'question-id'],
  regrade: ['from', 'run'],
} as const;
const credentialOptions = ['credentials-file', 'credential-ref'] as const;
const optional: Record<string, readonly string[]> = {
  answer: credentialOptions,
  'batch-run': [...credentialOptions, 'limit'],
};

async function main(command: string | undefined, args: string[]) {
  if (command === undefined || command === '--help' || command === '-h') {
    const commands = Object.entries(options).map(([name, keys]) => `  ${name} ${keys.map((key) => `--${key} <值>`).join(' ')}` +
      (optional[name] ? ` ${optional[name].map((key) => `[--${key} <值>]`).join(' ')}` : ''));
    process.stdout.write(['用法：node packages/semantic-eval/src/cli.ts <命令> [参数]', ...commands, ''].join('\n'));
    return;
  }
  if (!Object.hasOwn(options, command)) throw new Error(`未知命令 ${JSON.stringify(command)}。请运行 --help。`);
  const keys = options[command as keyof typeof options];
  const accepted = [...keys, ...(optional[command] ?? [])];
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
    case 'batch-create': {
      const ids = required('questions').split(',').map((id) => id.trim());
      if (ids.some((id) => !/^(?:0|[1-9][0-9]*)$/u.test(id) || !Number.isSafeInteger(Number(id)))) {
        throw new Error('--questions 需要以逗号分隔的非负整数题号。');
      }
      const model = describeModel(required('model-protocol'), required('model'), required('model-url'));
      result = await createBatch({ dataset: required('dataset'), dbRoot: required('db-root'), run: required('run'),
        ids: ids.map(Number), model, image: await localAnswerImage() });
      break;
    }
    case 'batch-run': {
      const run = required('run');
      const { model, image } = batchRuntime(run);
      const ordinaryHome = process.env.DSH_HOME || join(homedir(), '.dsh');
      const limit = values.limit === undefined ? undefined : Number(values.limit);
      let configured: Model | undefined;
      result = await runBatch(run, (input) => {
        configured ??= modelConfig(model.protocol, model.name, model.endpoint, values['credentials-file'], values['credential-ref']);
        return answerInContainer(input, configured, fetch, image.id);
      }, { limit, ordinaryHome });
      if (result.failures) process.exitCode = 1;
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
