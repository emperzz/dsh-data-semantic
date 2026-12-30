import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { access, appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { createEvaluationHome } from '../../scripts/evaluation.mjs';
import { isMainThread } from 'node:worker_threads';
import { readItem, readPlan } from '../../packages/semantic-eval/src/batch.ts';
import { EvaluationJobs } from '../../packages/semantic-plugin/src/evaluation-jobs.ts';
import { EvaluationReader, readBatchReport } from '../../packages/semantic-plugin/src/evaluation-host.ts';
import { birdFixture, installFixture, publishFixture } from './evaluation-fixture.mjs';

export async function fixture(t, synthetic = false, prepareModel = model => model, observeAnswer) {
  let jobs;
  t.after(() => jobs?.close());
  const source = await birdFixture(t);
  const dataset = JSON.parse(await readFile(source.dataset, 'utf8'));
  dataset[1].db_id = 'db1';
  await writeFile(source.dataset, JSON.stringify(dataset));
  source.directory = createEvaluationHome(join(source.directory, 'bird-dev'));
  await installFixture(source.directory, source);
  const file = join(source.directory, 'config.json');
  const runRoot = join(source.directory, 'semantic-eval');
  const config = { version: 1, runRoot, legacyBatches: [],
    models: [{ ...source.model, id: 'fixture', label: 'Fixture' }] };
  const save = () => writeFile(file, JSON.stringify(config));
  await save();
  const exists = (name) => access(join(runRoot, name)).then(() => true, () => false);
  const dshModels = {
    async prepare(model) {
      if (await exists('model-unavailable')) throw new Error('Synthetic model unavailable');
      return { model: prepareModel(model) };
    },
    async answer(input, _model, identity, signal) {
      const { paths, question } = input;
      observeAnswer?.(input, identity);
      assert.equal(isMainThread, true);
      if (await exists('model-unavailable')) assert.fail('An offline operation requested the model');
      const id = Number(question.match(/\d+$/u)[0]);
      await appendFile(join(runRoot, 'entered-' + id), '1');
      if (await exists('exit-during-answer')) {
        if (!signal.aborted) await once(signal, 'abort');
        await writeFile(join(runRoot, 'answer-cancelled'), '');
        return { status: 'host_error', code: 'process_interrupted', evidence: {} };
      }
      if (await exists('hold-' + id)) {
        await waitForFile(join(runRoot, 'release-' + id), signal);
      }
      if (await exists('failure-' + id)) return { status: 'model_error', code: 'RATE_LIMIT', evidence: {} };
      if (await exists('version-timeout')) return { status: 'host_error', code: 'snapshot_version_timeout',
        evidence: { snapshot_check: { command: 'version', attempts: 2, timed_out: true, elapsed_ms: 16251 } } };
      if (await exists('invalid-submission-' + id)) return { status: 'completed', text: 'Invalid final submission', evidence: {} };
      const wrong = await exists('wrong-database-' + id);
      const database = paths.find(({ path }) => path.startsWith(id === 37 && !wrong ? 'db0/' : 'db1/'));
      const args = { database_id: database.id, sql: 'SELECT value FROM sample' };
      return { status: 'completed', text: JSON.stringify(args), submission: args, evidence: {
        tool_calls: [{ name: 'query_sqlite', call_id: 'synthetic', status: 'completed', arguments: args }],
      } };
    },
  };
  const restart = async (catalogRoot = join(source.directory, 'knowledge')) => {
    await jobs?.close();
    jobs = new EvaluationJobs(file, source.directory, {
      dshModels, catalogRoot,
      ...(synthetic && { worker: new URL('./evaluation-worker.mjs', import.meta.url) }),
    });
    await jobs.ready;
    return jobs;
  };
  await restart();
  const preview = (questionIds = [37, 1]) => jobs.preview({ datasetId: 'dev', modelId: 'fixture', questionIds });
  return { ...source, runRoot, jobs, preview, config, file, save, restart, dshModels };
}

export function savedPredictionIds(run) {
  return readPlan(run).questions.filter(question => readItem(run, question, undefined, true).answer)
    .map(question => question.question_id);
}

export async function frozen(fixture, questionIds) {
  const { jobs, preview } = fixture;
  const { previewId } = await preview(questionIds);
  const create = jobs.create(previewId, randomUUID());
  assert.equal((await settled(jobs, create.jobId)).state, 'completed');
  return jobs.batches()[0];
}

export async function strategyPreview(jobs, batchId, strategy = 'A') {
  const { previewId } = await jobs.previewExecution(batchId, strategy);
  return { strategy, previewId };
}

export async function nativePreview(f, batchId, jobs = f.jobs) {
  const dir = join(f.dbRoot, 'db0', 'database_description');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'sample.csv'), 'original_column_name,column_name,column_description,data_format,value_description\nvalue,,synthetic,,');
  await publishFixture(f.dbRoot);
  return strategyPreview(jobs, batchId, 'B');
}

export async function prepareStrategy(jobs, batchId, selection) {
  const receipt = await jobs.addExecution(batchId, randomUUID(), selection ?? await strategyPreview(jobs, batchId));
  const job = await settled(jobs, receipt.jobId);
  assert.equal(job.state, 'completed', JSON.stringify(job));
  return jobs.executions(batchId).find(row => row.id === receipt.executionId);
}

export async function prepared(f, ids) {
  return prepareStrategy(f.jobs, (await frozen(f, ids)).id);
}

export async function runStrategy(jobs, batchId, selection) {
  const execution = await prepareStrategy(jobs, batchId, selection);
  const start = jobs.change('start', execution.id, execution.revision, randomUUID());
  assert.equal((await settled(jobs, start.jobId)).state, 'completed');
  return execution.id;
}

// B now scans the candidate databases before its first request. Under a
// concurrent full run this can exceed both the old 5s gate and 10s job wait.
export async function waitForFile(path, signal) {
  for (let attempt = 0; attempt < 1200; attempt++) {
    if (await access(path).then(() => true, () => false)) return;
    await setTimeout(25, undefined, { signal });
  }
  assert.fail('Missing fixture checkpoint: ' + path);
}

export async function settled(jobs, jobId) {
  for (let attempt = 0; attempt < 1200; attempt++) {
    const job = jobs.job(jobId);
    if (job && !['queued', 'running'].includes(job.state)) return job;
    await setTimeout(50);
  }
  assert.fail('Background evaluation did not settle');
}

// Exercise the real report reader on disk. Worker sharing and failures are
// covered separately in semantic-eval-web and the shared round report test.
export const inlineReports = { read: async input => readBatchReport(input) };

export function executionApi(f, jobs = f.jobs) {
  const reader = new EvaluationReader(f.file, jobs, inlineReports);
  const url = 'http://localhost/evaluation';
  async function result(response, status) {
    const data = await (await response).json();
    assert.equal((await response).status, typeof status === 'function' ? status(data) : status, JSON.stringify(data));
    // Only the B detail may return the fixture hint. Keep checking the rest of the response.
    if (data.question?.questionEvidence !== undefined) {
      assert.equal(jobs.executions(data.batchId).find(row => row.id === data.executionId)?.strategy, 'B');
    }
    const checked = JSON.stringify(data, function (key, value) {
      return this === data.question && key === 'questionEvidence' ? undefined : value;
    });
    assert.doesNotMatch(checked, /private evidence|dev\.json|dsh-semantic-eval:|SENTINEL/u);
    return data;
  }
  return {
    get: (params, status = 200) => result(reader.fetch(new Request(url + '?' + new URLSearchParams(params))), status),
    post: (body, status = 202) => result(reader.operate(new Request(url, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: randomUUID(), ...body }),
    })), status),
  };
}

export function planCommand({ roundId, previewId }, ...continueIds) {
  return { roundId, requestId: randomUUID(), previewId, continueIds };
}
