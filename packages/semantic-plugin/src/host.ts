import { basename, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import { assetUpdateCandidate, generateUlid, KnowledgeStore, KnowledgeStorageError, loadSchemaBundle, metricProposalCandidate } from 'dsh-semantic-core';
import { assetProposalTool } from './asset-proposal-tool.ts';
import { assetUpdateTool } from './asset-update-tool.ts';
import { metricProposalTool } from './metric-proposal-tool.ts';
import {
  assetCreationsPath, assetEditsPath, assetUpdatesPath, metricProposalsPath, type AssetCreationSummary,
  type AssetUpdateDetail, type AssetUpdateSummary, type AssetEditorDetail,
  type MetricProposalDetail, type MetricProposalSummary, type ReviewRequest, assetsPath, type AssetSummary, type AssetHistoryEntry,
  changesPath, type WorkbenchChangeSummary,
  assetBindingsPath, assetValidationPath,
} from './review-api.ts';
export const name = 'semantic-workbench';
export const inject = ['connection', 'tools'];

export interface Config {
  catalogRoot: string;
}

const owner = 'dsh-owner';
const changeId = /^[0-9A-HJKMNP-TV-Z]{26}$/u;

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

function isReviewRequest(value: unknown): value is ReviewRequest {
  return typeof value === 'object' && value !== null &&
    Object.keys(value).every((key) => ['id', 'decision', 'note'].includes(key)) &&
    'id' in value && typeof value.id === 'string' && changeId.test(value.id) &&
    'decision' in value && (value.decision === 'approve' || value.decision === 'reject') &&
    (!('note' in value) || (typeof value.note === 'string' && value.note.trim() !== ''));
}

function isJsonRequest(request: Request): boolean {
  return request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json';
}

function storageFailure(error: unknown, method: string): Response {
  if (!(error instanceof KnowledgeStorageError)) return json({ message: '语义服务无法完成请求。' }, 500);
  const diagnostics = error.diagnostics.map((item) => ({
    code: 'code' in item ? item.code : undefined, message: item.message, path: item.path, source: basename(item.source),
    candidate: item.source === error.candidateSource || undefined,
  }));
  const code = diagnostics[0]?.code;
  const status = code === 'ASSET_CREATION_NOT_FOUND' || code === 'METRIC_PROPOSAL_NOT_FOUND' ||
      code === 'ASSET_UPDATE_NOT_FOUND' || code === 'ASSET_EDIT_NOT_FOUND' ? 404
    : code === 'CATALOG_BUSY' || code === 'STORAGE_PATH_OCCUPIED' ||
        code?.startsWith('ASSET_CREATION_') || code?.startsWith('METRIC_PROPOSAL_') ||
        code?.endsWith('_CONFLICT') ? 409
      : method === 'GET' || code?.startsWith('STORAGE_') ? 500 : 422;
  return json({ message: '语义服务无法完成请求。', diagnostics }, status);
}

async function reviewRequest(request: Request, store: KnowledgeStore, kind: 'asset' | 'asset-update' | 'metric'): Promise<Response> {
  try {
    if (request.method === 'GET') {
      const id = new URL(request.url).searchParams.get('id');
      if (kind === 'asset-update') {
        if (id === null) {
          const records: AssetUpdateSummary[] = store.listAssetUpdates().map(({ id, document, status, created_at, operation }) =>
            ({ id, document, status, created_at, operation }));
          return json(records);
        }
        const record = store.getAssetUpdate(id);
        return record
          ? json({ ...record, candidate: record.apply?.after ?? assetUpdateCandidate(record) } satisfies AssetUpdateDetail)
          : json({ message: '找不到资产更新提案。' }, 404);
      }
      if (kind === 'metric') {
        if (id === null) {
          const records: MetricProposalSummary[] = store.listMetricProposals().map(({ id, document, status, created_at, operation }) =>
            ({ id, document, status, created_at, operation }));
          return json(records);
        }
        const record = store.getMetricProposal(id);
        return record
          ? json({ ...record, candidate: metricProposalCandidate(record) } satisfies MetricProposalDetail)
          : json({ message: '找不到指标提案。' }, 404);
      }
      if (id === null) {
        const records: AssetCreationSummary[] = store.listAssetCreations().map(({ id, document, status, created_at }) =>
          ({ id, document, status, created_at }));
        return json(records);
      }
      const record = store.getAssetCreation(id);
      return record ? json(record) : json({ message: '找不到创建提案。' }, 404);
    }

    if (!isJsonRequest(request)) return json({ message: '需要 JSON 审阅请求。' }, 415);
    const body: unknown = await request.json().catch(() => undefined);
    if (!isReviewRequest(body)) return json({ message: '审阅请求无效。' }, 400);

    const review = { by: owner, note: body.note };
    if (kind === 'asset-update') {
      return json(body.decision === 'approve'
        ? store.approveAssetUpdate(body.id, review)
        : store.rejectAssetUpdate(body.id, review));
    }
    if (kind === 'metric') {
      return json(body.decision === 'approve'
        ? store.approveMetricProposal(body.id, review)
        : store.rejectMetricProposal(body.id, review));
    }
    return json(body.decision === 'approve'
      ? store.approveAssetCreation(body.id, review)
      : store.rejectAssetCreation(body.id, review));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

async function assetEditRequest(request: Request, store: KnowledgeStore): Promise<Response> {
  try {
    if (request.method === 'GET') {
      const id = new URL(request.url).searchParams.get('id');
      if (id === null) return json(store.list('asset').map((asset) => asset.id));
      const asset = store.get('asset', id);
      return asset
        ? json({ asset, editId: generateUlid(Date.now()), edits: store.listAssetEdits(id) } satisfies AssetEditorDetail)
        : json({ message: '找不到资产。' }, 404);
    }

    if (!isJsonRequest(request)) return json({ message: '需要 JSON 编辑请求。' }, 415);
    const body: unknown = await request.json().catch(() => undefined);
    if (typeof body !== 'object' || body === null || !('id' in body) ||
        typeof body.id !== 'string' || !changeId.test(body.id)) {
      return json({ message: '资产编辑请求无效。' }, 400);
    }
    if (Object.keys(body).length === 1) return json(store.resumeAssetEdit(body.id));
    const note = 'note' in body ? body.note : undefined;
    if (!Object.keys(body).every((key) => ['id', 'assetId', 'before', 'after', 'note'].includes(key)) ||
        !('assetId' in body) || typeof body.assetId !== 'string' || !body.assetId.trim() ||
        !('before' in body) || !('after' in body) ||
        (note !== undefined && (typeof note !== 'string' || !note.trim()))) {
      return json({ message: '资产编辑请求无效。' }, 400);
    }
    return json(store.editAsset({ id: body.id, assetId: body.assetId, before: body.before, after: body.after,
      by: owner, note }));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

function assetDirectoryRequest(request: Request, store: KnowledgeStore): Response {
  try {
    const id = new URL(request.url).searchParams.get('id');
    if (id !== null) {
      if (!store.get('asset', id)) return json({ message: '找不到资产。' }, 404);
      return json(store.listAssetWorkflow(id).map((record): AssetHistoryEntry => ({
        id: record.id,
        kind: record.workflow === 'asset-edit' ? 'asset-edit' : record.operation === 'create' ? 'asset' : 'asset-update',
        status: record.status, created_at: record.created_at, proposer: record.proposer,
        rationale: record.rationale, review: record.review,
      })));
    }
    return json(store.listAssetsWithMetadata().map(({
      document: { id, table_name, kind, database, display_name, description, status }, updatedAt,
    }) => ({ id, table_name, kind, database, display_name, description, status, updated_at: updatedAt }) as AssetSummary));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

async function assetValidationRequest(request: Request, store: KnowledgeStore): Promise<Response> {
  if (!isJsonRequest(request)) return json({ message: '需要 JSON 校验请求。' }, 415);
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || !('assetId' in body) ||
      typeof body.assetId !== 'string' || !body.assetId.trim() || !('after' in body) ||
      !Object.keys(body).every((key) => key === 'assetId' || key === 'after')) {
    return json({ message: '资产校验请求无效。' }, 400);
  }
  try {
    store.validateAssetDraft(body.assetId, body.after);
    return json({ ok: true });
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

function changesRequest(request: Request, store: KnowledgeStore): Response {
  try {
    const id = new URL(request.url).searchParams.get('id');
    if (id !== null) {
      const edit = store.getAssetEdit(id);
      return edit ? json(edit) : json({ message: '找不到资产编辑记录。' }, 404);
    }
    return json(store.listWorkbenchChanges().map((record): WorkbenchChangeSummary => {
      const { id, operation, status, created_at, proposer, rationale } = record;
      const { type, id: target } = record.document;
      const kind = type === 'metric' ? 'metric'
        : record.workflow === 'asset-edit' ? 'asset-edit' : operation === 'create' ? 'asset' : 'asset-update';
      return { id, kind, document: { type, id: target }, operation, status, created_at, proposer, rationale };
    }));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

export function apply(ctx: Context, config: Config): void {
  if (typeof config?.catalogRoot !== 'string' || !isAbsolute(config.catalogRoot)) {
    throw new Error('semantic-workbench requires an absolute catalogRoot');
  }
  const schemaDir = fileURLToPath(new URL('./schema/', import.meta.url));
  const store = new KnowledgeStore(config.catalogRoot, { bundle: loadSchemaBundle(schemaDir) });

  ctx.tools.register(assetProposalTool(store));
  ctx.tools.register(assetUpdateTool(store));
  ctx.tools.register(metricProposalTool(store));
  for (const [kind, path] of [['asset', assetCreationsPath], ['asset-update', assetUpdatesPath], ['metric', metricProposalsPath]] as const) {
    ctx.connection.fetch.register({
      path: `/${path}`,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: (request) => reviewRequest(request, store, kind),
    });
  }
  ctx.connection.fetch.register({
    path: `/${assetEditsPath}`,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: (request) => assetEditRequest(request, store),
  });
  ctx.connection.fetch.register({
    path: `/${assetsPath}`,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => assetDirectoryRequest(request, store),
  });
  ctx.connection.fetch.register({
    path: `/${assetBindingsPath}`,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        return json(store.listAssetBindings());
      } catch (error) {
        return storageFailure(error, request.method);
      }
    },
  });
  ctx.connection.fetch.register({
    path: `/${assetValidationPath}`,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: (request) => assetValidationRequest(request, store),
  });
  ctx.connection.fetch.register({
    path: `/${changesPath}`,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => changesRequest(request, store),
  });
}
