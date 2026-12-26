import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { publishText } from 'dsh-semantic-core';
import { validConcurrency } from '../../semantic-eval/src/concurrency.ts';
import { readDataset } from '../../semantic-eval/src/dataset.ts';
import { isRecord } from '../../semantic-eval/src/inputs.ts';
import { matchesModelReference } from '../../semantic-eval/src/model-gateway.ts';
import { candidateDatabases } from '../../semantic-eval/src/snapshot.ts';
import type { EvaluationSettings } from './evaluation-api.ts';
import { parseManagedEvaluationConfig, readEvaluationConfig } from './evaluation-config.ts';
import { managedDataset } from './evaluation-datasets.ts';
import { checkDatabase } from './dataset-install.ts';
import type { DshEvaluationModels } from './evaluation-dsh-models.ts';
import { checkEvaluationStore, EvaluationError, openEvaluationRoot } from './evaluation-control.ts';

const fields = ['revision', 'modelId'] as const;
type Draft = Pick<EvaluationSettings, typeof fields[number]> & { concurrency?: number };

function isDraft(value: unknown): value is Draft {
  return isRecord(value) && Object.keys(value).every(key => key === 'concurrency' || key === 'revision' || key === 'modelId') &&
    (value.concurrency === undefined || validConcurrency(value.concurrency)) &&
    fields.every((field) => typeof value[field] === 'string' && value[field].length > 0 && value[field].length <= 4096);
}

class SettingsError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function response(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function expectRevision(actual: string, expected: string) {
  if (actual !== expected) throw new SettingsError(409, '评测设置已更新，请重新载入后再保存。');
}

export class EvaluationSettingsService {
  constructor(private readonly file: string, private readonly home: string, private readonly dshModels: DshEvaluationModels,
    private readonly activate: () => Promise<void>) {}

  private registry() {
    let raw;
    let exists = true;
    try { raw = readEvaluationConfig(this.file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      exists = false;
      raw = { version: 1 };
    }
    const config = parseManagedEvaluationConfig(raw, this.home);
    const revision = createHash('sha256').update(exists ? JSON.stringify(raw) : '').digest('hex');
    return { raw, exists, config, revision };
  }

  private async form({ raw, config, revision }: ReturnType<EvaluationSettingsService['registry']>): Promise<EvaluationSettings> {
    const saved = isRecord(raw.webSettings) ? raw.webSettings : undefined;
    const source = managedDataset(this.home);
    const models = await this.dshModels.options();
    const registration = typeof saved?.modelId === 'string' ? config.models.get(saved.modelId) : undefined;
    const selected = registration && models.find(({ descriptor }) => matchesModelReference(descriptor, registration.descriptor));
    return {
      revision, concurrency: config.concurrency, available: source && { questions: source.questions, databases: source.databases.length },
      modelId: selected?.id ?? '',
      models: models.map(({ id, label }) => ({ id, label })),
    };
  }

  private async save(draft: Draft): Promise<EvaluationSettings> {
    const current = this.registry();
    expectRevision(current.revision, draft.revision);
    const { raw, config } = current;
    const model = (await this.dshModels.options()).find(({ id }) => id === draft.modelId);
    if (!model) throw new SettingsError(422, '所选 DSH 模型不存在，请重新载入设置。');
    try { await this.dshModels.prepare(model.descriptor); }
    catch { throw new SettingsError(422, '所选 DSH 模型不可用，请检查 DSH 模型设置。'); }

    const dataset = config.datasets.values().next().value;
    if (!dataset) throw new SettingsError(422, '数据集未就绪，请先在正式工作台的「评测」中下载。');
    let questions, discovery;
    try {
      const input = readDataset(dataset.datasetFile);
      questions = input.questions;
      discovery = await candidateDatabases(dataset.dbRoot, [...new Set(questions.map(({ db_id }) => db_id))], input.kind);
      for (const { path } of discovery.databases) checkDatabase(join(dataset.dbRoot, path));
    } catch { throw new SettingsError(422, '受管题集或候选库不可用，请在正式工作台核对数据集。'); }
    expectRevision(this.registry().revision, draft.revision);
    try { openEvaluationRoot(config.runRoot); }
    catch { throw new SettingsError(503, '评测运行目录不可用，请检查宿主路径和写入权限后重试。'); }
    checkEvaluationStore(config.runRoot);

    const existing = [...config.models.values()].find(({ descriptor }) => matchesModelReference(descriptor, model.descriptor));
    const modelId = existing?.id ?? model.id;
    if (!existing && config.models.has(modelId)) throw new SettingsError(422, '模型标识已绑定其他 DSH 路由，请核对登记文件。');
    const next = {
      version: 1, runRoot: raw.runRoot, legacyBatches: raw.legacyBatches,
      models: [...config.models.values()].map(({ id, label, descriptor }) => ({ id, label, ...descriptor }))
        .concat(existing ? [] : [{ id: modelId, label: model.label, ...model.descriptor }]),
      webSettings: { modelId, concurrency: draft.concurrency ?? config.concurrency },
    };
    publishText(this.file, JSON.stringify(next, null, 2) + '\n', current.exists ? 'replace' : 'create');
    try { await this.activate(); }
    catch { throw new SettingsError(503, '设置已保存，但评测后台未启动。请检查运行目录，重新载入设置后重试。'); }
    return { ...await this.form(this.registry()), counts: { questions: questions.length, databases: discovery.databases.length } };
  }

  async request(request: Request) {
    try {
      if (new URL(request.url).search) throw new SettingsError(400, '评测设置请求无效。');
      if (request.method === 'GET') return response(await this.form(this.registry()));
      if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new SettingsError(415, '需要 JSON 请求。');
      }
      const body: unknown = await request.json().catch(() => undefined);
      if (!isDraft(body)) throw new SettingsError(400, '评测设置请求无效。');
      return response(await this.save(body));
    } catch (error) {
      if (error instanceof SettingsError || error instanceof EvaluationError) return response({ message: error.message }, error.status);
      return response({ message: '无法读取或保存评测设置，请检查宿主的登记文件和目录权限。' }, 503);
    }
  }
}
