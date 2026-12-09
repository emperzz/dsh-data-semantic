import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { publishText } from 'dsh-semantic-core';
import { isRecord, loadDataset } from '../../semantic-eval/src/bird.ts';
import { describeModel, modelFromCredential } from '../../semantic-eval/src/model-gateway.ts';
import { birdDatabases } from '../../semantic-eval/src/snapshot.ts';
import type { EvaluationSettings } from './evaluation-api.ts';
import { evaluationLocalPath, parseManagedEvaluationConfig, readEvaluationConfig, type EvaluationModel } from './evaluation-config.ts';
import { openEvaluationRoot } from './evaluation-control.ts';

const presetId = 'minimax-cn';
const presetLabel = 'MiniMax M3.1 Flash（中国区）';
const presetName = 'MiniMax-M3.1-Flash';
const presetEndpoint = 'https://api.minimaxi.com/anthropic/v1/messages';
const presetRef = 'MINIMAX_CN_API_KEY';
const fields = ['revision', 'datasetFile', 'dbRoot', 'modelId'] as const;
type Draft = Pick<EvaluationSettings, typeof fields[number]>;

function isDraft(value: unknown): value is Draft {
  return isRecord(value) && Object.keys(value).length === fields.length &&
    fields.every((field) => typeof value[field] === 'string' && value[field].length > 0 && value[field].length <= 4096);
}

function credentialReady({ descriptor, credential }: EvaluationModel) {
  try {
    modelFromCredential(descriptor, credential);
    return true;
  } catch { return false; }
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

export class BirdEvaluationSettings {
  constructor(private readonly file: string, private readonly home: string, private readonly userHome: string,
    private readonly activate: () => Promise<void>) {}

  private registry() {
    let raw;
    let exists = true;
    try { raw = readEvaluationConfig(this.file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      exists = false;
      raw = { version: 1, legacyBatches: [] };
    }
    const config = parseManagedEvaluationConfig(raw, this.home);
    const revision = createHash('sha256').update(exists ? JSON.stringify(raw) : '').digest('hex');
    return { raw, exists, config, revision };
  }

  private preset(): EvaluationModel {
    return {
      id: presetId, label: presetLabel, descriptor: describeModel('anthropic', presetName, presetEndpoint),
      credential: { kind: 'dsh-ref', file: join(this.home, '.credentials.yaml'), ref: presetRef,
        ...(this.home !== this.userHome && { fallbackFile: join(this.userHome, '.credentials.yaml') }) },
    };
  }

  private form({ raw, config, revision }: ReturnType<BirdEvaluationSettings['registry']>): EvaluationSettings {
    const saved = isRecord(raw.webSettings) ? raw.webSettings : undefined;
    const dataset = typeof saved?.datasetId === 'string' ? config.datasets.get(saved.datasetId) : undefined;
    const models = [...config.models.values()];
    if (!config.models.has(presetId)) models.push(this.preset());
    return {
      revision, datasetFile: dataset?.datasetFile ?? '', dbRoot: dataset?.dbRoot ?? '',
      modelId: typeof saved?.modelId === 'string' ? saved.modelId : '',
      models: models.map((model) => ({ id: model.id, label: model.label, credentialReady: credentialReady(model) })),
    };
  }

  private async save(draft: Draft): Promise<EvaluationSettings> {
    const current = this.registry();
    expectRevision(current.revision, draft.revision);
    const { raw, config } = current;
    const model = config.models.get(draft.modelId) ?? (draft.modelId === presetId ? this.preset() : undefined);
    if (!model || !credentialReady(model)) throw new SettingsError(422, '所选模型的凭据不可用，请检查宿主凭据配置。');

    let datasetFile, questions;
    try {
      datasetFile = realpathSync.native(evaluationLocalPath(draft.datasetFile.trim()));
      if (!lstatSync(datasetFile).isFile()) throw new Error('Invalid dataset file');
      ({ questions } = loadDataset(datasetFile));
      if (!questions.length) throw new Error('Empty dataset');
    } catch { throw new SettingsError(422, '题集文件必须是宿主上可读的 BIRD Dev JSON 文件，且至少包含一道题。'); }
    let discovery;
    try {
      discovery = await birdDatabases(evaluationLocalPath(draft.dbRoot.trim()), [...new Set(questions.map(({ db_id }) => db_id))]);
      for (const { path } of discovery.databases) {
        const database = new DatabaseSync(join(discovery.db_root, path), { readOnly: true });
        try { database.prepare('SELECT name FROM sqlite_schema LIMIT 1').get(); }
        finally { database.close(); }
      }
    } catch { throw new SettingsError(422, '候选数据库目录必须包含可读取的 11 个 BIRD Dev 库，并覆盖题集中的目标库。'); }
    expectRevision(this.registry().revision, draft.revision);
    try { openEvaluationRoot(config.runRoot); }
    catch { throw new SettingsError(503, '评测运行目录不可用，请检查宿主路径和写入权限后重试。'); }

    const saved = isRecord(raw.webSettings) ? raw.webSettings : undefined;
    let datasetId = typeof saved?.datasetId === 'string' && config.datasets.has(saved.datasetId) ? saved.datasetId : 'bird-dev-web';
    if (datasetId !== saved?.datasetId) {
      for (let suffix = 2; config.datasets.has(datasetId); suffix++) datasetId = 'bird-dev-web-' + suffix;
    }
    const dataset = { id: datasetId, label: 'BIRD Dev（工作台）', datasetFile, dbRoot: discovery.db_root };
    const previousDatasets = Array.isArray(raw.datasets) ? raw.datasets : [];
    const previousModels = Array.isArray(raw.models) ? raw.models : [];
    const next = {
      ...raw,
      datasets: [...previousDatasets.filter((entry) => entry.id !== datasetId), dataset],
      models: config.models.has(model.id) ? previousModels : [...previousModels, {
        id: model.id, label: model.label, ...model.descriptor, credential: model.credential,
      }],
      webSettings: { datasetId, modelId: model.id },
    };
    publishText(this.file, JSON.stringify(next, null, 2) + '\n', current.exists ? 'replace' : 'create');
    try { await this.activate(); }
    catch { throw new SettingsError(503, '设置已保存，但评测后台未启动。请检查运行目录，重新载入设置后重试。'); }
    return { ...this.form(this.registry()), counts: { questions: questions.length, databases: discovery.databases.length } };
  }

  async request(request: Request) {
    try {
      if (new URL(request.url).search) throw new SettingsError(400, '评测设置请求无效。');
      if (request.method === 'GET') return response(this.form(this.registry()));
      if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new SettingsError(415, '需要 JSON 请求。');
      }
      const body: unknown = await request.json().catch(() => undefined);
      if (!isDraft(body)) throw new SettingsError(400, '评测设置请求无效。');
      return response(await this.save(body));
    } catch (error) {
      if (error instanceof SettingsError) return response({ message: error.message }, error.status);
      return response({ message: '无法读取或保存评测设置，请检查宿主的登记文件和目录权限。' }, 503);
    }
  }
}
