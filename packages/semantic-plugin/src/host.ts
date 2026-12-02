import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import { KnowledgeStore, KnowledgeStorageError, loadSchemaBundle, metricProposalCandidate } from 'dsh-semantic-core';
import { assetProposalTool } from './asset-proposal-tool.ts';
import { metricProposalTool } from './metric-proposal-tool.ts';
import {
  assetCreationsPath, metricProposalsPath, type AssetCreationSummary, type MetricProposalDetail,
  type MetricProposalSummary, type ReviewRequest,
} from './review-api.ts';
import { statusPath, type WorkbenchStatus } from './status.ts';

export const name = 'semantic-workbench';
export const inject = ['connection', 'tools'];

export interface Config {
  catalogRoot: string;
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

function isReviewRequest(value: unknown): value is ReviewRequest {
  return typeof value === 'object' && value !== null &&
    Object.keys(value).every((key) => ['id', 'decision', 'note'].includes(key)) &&
    'id' in value && typeof value.id === 'string' && /^[0-9A-HJKMNP-TV-Z]{26}$/u.test(value.id) &&
    'decision' in value && (value.decision === 'approve' || value.decision === 'reject') &&
    (!('note' in value) || (typeof value.note === 'string' && value.note.trim() !== ''));
}

async function reviewRequest(request: Request, store: KnowledgeStore, kind: 'asset' | 'metric'): Promise<Response> {
  try {
    if (request.method === 'GET') {
      const id = new URL(request.url).searchParams.get('id');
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

    const type = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
    if (type !== 'application/json') return json({ message: '需要 JSON 审阅请求。' }, 415);
    const body: unknown = await request.json().catch(() => undefined);
    if (!isReviewRequest(body)) return json({ message: '审阅请求无效。' }, 400);

    const review = { by: 'dsh-owner', note: body.note };
    if (kind === 'metric') {
      return json(body.decision === 'approve'
        ? store.approveMetricProposal(body.id, review)
        : store.rejectMetricProposal(body.id, review));
    }
    return json(body.decision === 'approve'
      ? store.approveAssetCreation(body.id, review)
      : store.rejectAssetCreation(body.id, review));
  } catch (error) {
    if (!(error instanceof KnowledgeStorageError)) return json({ message: '语义服务无法完成请求。' }, 500);
    const diagnostics = error.diagnostics.map((item) => ({
      code: 'code' in item ? item.code : undefined, message: item.message, path: item.path,
    }));
    const code = diagnostics[0]?.code;
    const status = code === 'ASSET_CREATION_NOT_FOUND' || code === 'METRIC_PROPOSAL_NOT_FOUND' ? 404
      : code === 'CATALOG_BUSY' || code === 'STORAGE_PATH_OCCUPIED' ||
          code?.startsWith('ASSET_CREATION_') || code?.startsWith('METRIC_PROPOSAL_') ? 409
        : request.method === 'GET' || code?.startsWith('STORAGE_') ? 500 : 422;
    return json({ message: '语义服务无法完成请求。', diagnostics }, status);
  }
}

export function apply(ctx: Context, config: Config): void {
  if (typeof config?.catalogRoot !== 'string' || !isAbsolute(config.catalogRoot)) {
    throw new Error('semantic-workbench requires an absolute catalogRoot');
  }
  const schemaDir = fileURLToPath(new URL('./schema/', import.meta.url));
  const store = new KnowledgeStore(config.catalogRoot, { bundle: loadSchemaBundle(schemaDir) });

  ctx.tools.register(assetProposalTool(store));
  ctx.tools.register(metricProposalTool(store));
  ctx.connection.fetch.register({
    path: `/${statusPath}`,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => json({ ready: true } satisfies WorkbenchStatus),
  });
  for (const [kind, path] of [['asset', assetCreationsPath], ['metric', metricProposalsPath]] as const) {
    ctx.connection.fetch.register({
      path: `/${path}`,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: (request) => reviewRequest(request, store, kind),
    });
  }
}
