import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import type {} from '@deepseek-ai/dsh-llm';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import type {} from '@deepseek-ai/dsh-plugin-manager/types';
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-session-persistence';
import type {} from '@deepseek-ai/dsh-workspace';
import {
  assetUpdateCandidate, generateUlid, isAssetImport, KNOWLEDGE_OBJECT_KINDS, knowledgeProposalCandidate, KnowledgeStore,
  KnowledgeStorageError, loadSchemaBundle, metricProposalCandidate, SQLiteSources, type ChangeRecord, type KnowledgeProposalKind,
  type AssetImportPreview, type AssetUpdateDiagnostic, type MaintenanceRequest,
} from 'dsh-semantic-core';
import { assetProposalTool } from './asset-proposal-tool.ts';
import { metricProposalTool } from './metric-proposal-tool.ts';
import { knowledgeProposalTool } from './knowledge-proposal-tool.ts';
import { knowledgeDiscoveryTools, metricMatchReceipt } from './knowledge-discovery-tools.ts';
import { proposalBatchTool } from './proposal-batch-tool.ts';
import { defaultSkillIds, managedSkillProvider, ManagedSkills, managedSkillsRequest, registerManagedSkills } from './managed-skills.ts';
import { managedSkillsPath } from './skill-api.ts';
import { isDatasetId, type DatasetId, environmentPath, evaluationPath, evaluationSettingsPath } from './evaluation-api.ts';
import { checkEvaluationHome, checkFormalPaths } from './evaluation-environment.ts';
import { EvaluationWrites, registerEvaluationControl, registerEnvironmentList } from './evaluation-launcher.ts';
import { evaluationSourceScope, builderTools, restrictEvaluationAgents } from './evaluation-access.ts';
import { documentRevision, restoreDocuments } from './maintenance-documents.ts';
import { BatchReportReader, EvaluationReader } from './evaluation-host.ts';
import type { AnswerSession } from '../../semantic-eval/src/container.ts';
import { matchesReview, reviewSession } from './evaluation-review-session.ts';
import { DshEvaluationModels } from './evaluation-dsh-models.ts';
import { EvaluationJobs } from './evaluation-jobs.ts';
import { EvaluationSettingsService } from './evaluation-settings.ts';
import { configureEvaluationSQLiteWorker } from '../../semantic-eval/src/run.ts';
import { instanceSummary } from './instance-summary.ts';
import { sqlitePath } from './sqlite-api.ts';
import { sqliteRequest, sqliteTools, SQLiteTargets } from './sqlite-host.ts';
import { maintenanceSummaryTool, delegatedTask } from './maintenance-summary.ts';
import type { QueryEvidenceHost } from './query-evidence.ts';
import {
  assetCreationsPath, assetImportsPath, lineageAttachmentsPath, assetEditsPath, assetUpdatesPath, metricProposalsPath,
  type AssetUpdateCheck, type AssetUpdateDetail, type AssetUpdateRequest, type AssetEditorDetail,
  type MetricProposalDetail, type ReviewRequest, assetsPath, type AssetSummary, type AssetHistoryEntry,
  changesPath, maintenancePath, proposalBatchesPath, autoReviewPolicyPath, type WorkbenchChangeSummary,
  assetBindingsPath, assetValidationPath,
  knowledgeObjectsPath, knowledgeObjectValidationPath, knowledgeProposalPaths, metricMatchPath, type KnowledgeObjectKind,
  type KnowledgeObjectDetail, type KnowledgeObjectSummary, type KnowledgeObjectUsage, type KnowledgeProposalDetail, type WorkbenchDiagnostic,
} from './review-api.ts';
export const name = 'semantic-workbench';
export const inject = ['connection', 'tools'];

export interface Config {
  catalogRoot: string;
  environment?: DatasetId;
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

function workbenchDiagnostics(items: readonly AssetUpdateDiagnostic[], candidateSource?: string): WorkbenchDiagnostic[] {
  return items.map((item) => ({
    code: 'code' in item ? item.code : undefined, message: item.message, path: item.path, source: basename(item.source),
    relatedId: 'relatedId' in item ? item.relatedId : undefined,
    candidate: item.source === candidateSource || undefined, columnConflict: item.columnConflict,
  }));
}

function storageFailure(error: unknown, method: string): Response {
  if (!(error instanceof KnowledgeStorageError)) return json({ message: '语义服务无法完成请求。' }, 500);
  const diagnostics = workbenchDiagnostics(error.diagnostics, error.candidateSource);
  const code = diagnostics[0]?.code;
  const status = code === 'ASSET_CREATION_NOT_FOUND' || code === 'METRIC_PROPOSAL_NOT_FOUND' ||
      code === 'ASSET_UPDATE_NOT_FOUND' || code === 'ASSET_EDIT_NOT_FOUND' ||
      code === 'KNOWLEDGE_EDIT_NOT_FOUND' || code === 'KNOWLEDGE_PROPOSAL_NOT_FOUND' ||
      code === 'MAINTENANCE_NOT_FOUND' || code === 'BATCH_NOT_FOUND' || code === 'ASSET_IMPORT_NOT_FOUND' || code === 'LINEAGE_NOT_FOUND' ? 404
    : code === 'ASSET_UPDATE_AUTHORIZATION' || code === 'AUTO_REVIEW_AUTHORIZATION' ? 403
    : code === 'CATALOG_BUSY' || code === 'STORAGE_PATH_OCCUPIED' ||
        code?.startsWith('ASSET_CREATION_') || code?.startsWith('METRIC_PROPOSAL_') ||
        code === 'KNOWLEDGE_PROPOSAL_PENDING' || ['ASSET_IMPORT_DEPENDENCY_CHANGED', 'ASSET_IMPORT_DEPENDENCY_UNAVAILABLE', 'ASSET_IMPORT_CONFIRMATION_CHANGED',
          'ASSET_IMPORT_TARGET_EXISTS', 'MAINTENANCE_STALE', 'MAINTENANCE_TARGET_OCCUPIED',
          'MAINTENANCE_REFERENCE', 'MAINTENANCE_OPEN_CHANGE'].includes(code ?? '') || code?.endsWith('_CONFLICT') ? 409
      : method === 'GET' || code?.startsWith('STORAGE_') ? 500 : 422;
  return json({ message: '语义服务无法完成请求。', diagnostics }, status);
}

function isAssetUpdateRequest(value: unknown): value is AssetUpdateRequest {
  if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string' || !changeId.test(value.id) ||
      !('decision' in value)) return false;
  const keys = Object.keys(value);
  const accepts = (...allowed: string[]) => keys.every((key) => ['id', 'decision', ...allowed].includes(key));
  const validNote = !('note' in value) || (typeof value.note === 'string' && Boolean(value.note.trim()));
  switch (value.decision) {
    case 'preflight': return accepts('candidate', 'draftBase');
    case 'approve': return accepts('note', 'basis', 'candidate', 'draftBase') && validNote &&
      (!('basis' in value) || (typeof value.basis === 'string' && /^[a-f0-9]{64}$/u.test(value.basis)));
    case 'reject':
    case 'withdraw': return accepts('note') && validNote;
    case 'replace': return accepts('requestId', 'rationale', 'proposal', 'before') &&
      'requestId' in value && typeof value.requestId === 'string' && Boolean(value.requestId.trim()) &&
      'rationale' in value && typeof value.rationale === 'string' && Boolean(value.rationale.trim()) && 'proposal' in value;
    default: return false;
  }
}

function assetUpdateDecision(body: AssetUpdateRequest, store: KnowledgeStore): Response {
  const actor = { by: owner, owner: true } as const;
  switch (body.decision) {
    case 'preflight': {
      const { candidateSource, diagnostics, ...result } = store.preflightAssetUpdate(body.id, body.candidate, body.draftBase);
      return json({ ...result, diagnostics: workbenchDiagnostics(diagnostics, candidateSource) } satisfies AssetUpdateCheck);
    }
    case 'approve': return json(store.approveAssetUpdate(body.id, {
      by: owner, note: body.note, candidate: body.candidate, draftBase: body.draftBase, basis: body.basis, requireBasis: true,
    }));
    case 'reject': return json(store.rejectAssetUpdate(body.id, { by: owner, note: body.note }));
    case 'withdraw': return json(store.withdrawAssetUpdate(body.id, actor, body.note));
    case 'replace': {
      const original = store.getAssetUpdate(body.id);
      if (!original) return json({ message: '找不到资产更新提案。' }, 404);
      return json(store.submitAssetUpdate({ assetId: original.document.id, dshSessionId: original.dsh_session_id,
        proposer: owner, replaces: original.id, requestId: body.requestId, rationale: body.rationale,
        proposal: body.proposal, replacementBase: body.before,
      }, actor));
    }
  }
}

async function reviewRequest(request: Request, store: KnowledgeStore,
  kind: 'asset' | 'asset-update' | 'metric' | KnowledgeProposalKind): Promise<Response> {
  try {
    if (request.method === 'GET') {
      const id = new URL(request.url).searchParams.get('id');
      if (!id) return json({ message: '请提供提案 ID。' }, 400);
      if (kind === 'field' || kind === 'domain') {
        const record = store.getKnowledgeProposal(kind, id);
        return record
          ? json({ ...record, candidate: record.apply?.after ?? knowledgeProposalCandidate(record) } satisfies KnowledgeProposalDetail)
          : json({ message: '找不到知识提案。' }, 404);
      }
      if (kind === 'asset-update') {
        const record = store.getAssetUpdate(id);
        return record
          ? json({ ...record, candidate: assetUpdateCandidate(record) } satisfies AssetUpdateDetail)
          : json({ message: '找不到资产更新提案。' }, 404);
      }
      if (kind === 'metric') {
        const record = store.getMetricProposal(id);
        return record
          ? json({ ...record, candidate: metricProposalCandidate(record) } satisfies MetricProposalDetail)
          : json({ message: '找不到指标提案。' }, 404);
      }
      const record = store.getAssetCreation(id);
      return record ? json(record) : json({ message: '找不到创建提案。' }, 404);
    }

    if (!isJsonRequest(request)) return json({ message: '需要 JSON 审阅请求。' }, 415);
    const body: unknown = await request.json().catch(() => undefined);
    if (kind === 'asset-update') {
      return isAssetUpdateRequest(body) ? assetUpdateDecision(body, store) : json({ message: '审阅请求无效。' }, 400);
    }
    if (!isReviewRequest(body)) return json({ message: '审阅请求无效。' }, 400);

    const review = { by: owner, note: body.note };
    if (kind === 'field' || kind === 'domain') {
      return json(store.reviewKnowledgeProposal(kind, body.id, review, body.decision === 'approve' ? 'approved' : 'rejected'));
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
      const params = new URL(request.url).searchParams;
      const id = params.get('id');
      if (id === null) return params.get('draft') === '1'
        ? json({ editId: generateUlid(Date.now()) })
        : json(store.list('asset').map((asset) => asset.id));
      if (params.get('exists') === '1') return store.hasPublishedObject('asset', id)
        ? json({ exists: true }) : json({ message: '找不到资产。' }, 404);
      const asset = store.get('asset', id);
      if (!asset) return json({ message: '找不到资产。' }, 404);
      return json({ asset, editId: generateUlid(Date.now()), history: assetHistory(store, id) } satisfies AssetEditorDetail);
    }

    if (!isJsonRequest(request)) return json({ message: '需要 JSON 编辑请求。' }, 415);
    const body: unknown = await request.json().catch(() => undefined);
    if (typeof body !== 'object' || body === null || !('id' in body) ||
        typeof body.id !== 'string' || !changeId.test(body.id)) {
      return json({ message: '资产编辑请求无效。' }, 400);
    }
    if (Object.keys(body).length === 1) return json(store.resumeAssetEdit(body.id));
    const note = 'note' in body ? body.note : undefined;
    if (note !== undefined && (typeof note !== 'string' || !note.trim())) {
      return json({ message: '资产编辑请求无效。' }, 400);
    }
    if ('operation' in body && body.operation === 'create' && 'after' in body &&
        Object.keys(body).every((key) => ['id', 'operation', 'after', 'note'].includes(key))) {
      return json(store.createAsset({ id: body.id, after: body.after, by: owner, note }), 201);
    }
    if (!Object.keys(body).every((key) => ['id', 'assetId', 'before', 'after', 'note'].includes(key)) ||
        !('assetId' in body) || typeof body.assetId !== 'string' || !body.assetId.trim() ||
        !('before' in body) || !('after' in body)) {
      return json({ message: '资产编辑请求无效。' }, 400);
    }
    return json(store.editAsset({ id: body.id, assetId: body.assetId, before: body.before, after: body.after,
      by: owner, note }));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

async function assetImportRequest(request: Request, store: KnowledgeStore): Promise<Response> {
  const previewResponse = (preview: AssetImportPreview) => json({
    ...preview, members: preview.members.map((member) => ({ ...member, path: basename(member.path) })),
    diagnostics: preview.diagnostics.map((item) => ({ ...item, source: basename(item.source) })),
  });
  try {
    if (request.method === 'GET') {
      const id = new URL(request.url).searchParams.get('id');
      if (!id || !changeId.test(id)) return json({ message: '联合建档请求无效。' }, 400);
      const preview = store.getAssetImport(id);
      if (!preview) return json({ message: '找不到联合建档提案。' }, 404);
      return previewResponse(preview);
    }
    if (!isJsonRequest(request)) return json({ message: '需要 JSON 审阅请求。' }, 415);
    const body: unknown = await request.json().catch(() => undefined);
    if (!body || typeof body !== 'object') return json({ message: '联合建档审阅请求无效。' }, 400);
    if ('action' in body) {
      if (body.action !== 'preview' || !('id' in body) || typeof body.id !== 'string' || !changeId.test(body.id) ||
          !('candidate' in body) || Object.keys(body).some((key) => !['action', 'id', 'candidate'].includes(key))) {
        return json({ message: '联合建档预览请求无效。' }, 400);
      }
      return previewResponse(store.previewAssetImport(body.id, body.candidate));
    }
    const { confirmation, candidate, ...review } = body as Record<string, unknown>;
    if (!isReviewRequest(review) || (candidate !== undefined && review.decision !== 'approve') || (confirmation !== undefined &&
        (review.decision !== 'approve' || typeof confirmation !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(confirmation)))) {
      return json({ message: '联合建档审阅请求无效。' }, 400);
    }
    return json(store.reviewAssetImport(review.id, review.decision, { by: owner, note: review.note, confirmation, candidate }));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

async function lineageAttachmentRequest(request: Request, store: KnowledgeStore): Promise<Response> {
  const invalid = () => json({ message: '血缘挂载请求无效。' }, 400);
  try {
    if (request.method === 'GET') {
      const params = new URL(request.url).searchParams;
      const id = params.get('id');
      if (!id?.trim()) return invalid();
      if (params.get('candidates') === '1') return json(store.getLineageCandidates(id));
      if (!changeId.test(id)) return invalid();
      const detail = store.getLineageAttachment(id);
      return detail ? json({ ...detail, diagnostics: workbenchDiagnostics(detail.diagnostics) })
        : json({ message: '找不到血缘挂载记录。' }, 404);
    }
    if (!isJsonRequest(request)) return json({ message: '需要 JSON 血缘挂载请求。' }, 415);
    const body: unknown = await request.json().catch(() => undefined);
    if (!body || typeof body !== 'object' || !('action' in body)) return invalid();
    if (body.action === 'resume' && 'id' in body && typeof body.id === 'string' && changeId.test(body.id)) {
      return json(store.resumeLineageAttachment(body.id));
    }
    if (!('request' in body)) return invalid();
    if (body.action === 'preview') {
      const preview = store.previewLineageAttachment(body.request);
      return json({ ...preview, diagnostics: workbenchDiagnostics(preview.diagnostics) });
    }
    return body.action === 'confirm' ? json(store.attachLineage(body.request, owner)) : invalid();
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

function assetHistory(store: KnowledgeStore, id: string): AssetHistoryEntry[] {
  return store.listDocumentHistory('asset', id).map((record) => ({
    id: record.id,
    kind: record.workflow === 'lineage-attachment' ? 'lineage-attachment'
      : record.workflow === 'document-maintenance' ? 'document-maintenance'
      : isAssetImport(record) ? 'asset-import'
        : record.workflow === 'asset-edit' ? 'asset-edit' : record.operation === 'create' ? 'asset' : 'asset-update',
    ...(record.workflow === 'asset-edit' && record.operation === 'create' ? { operation: 'create' } as const : {}),
    ...(record.workflow === 'document-maintenance' ? { operation: record.operation } : {}),
    ...(record.operation === 'delete' && { origin: record.origin }),
    status: record.status, created_at: record.created_at, proposer: record.proposer,
    rationale: record.rationale, review: record.review,
  }));
}

function assetDirectoryRequest(request: Request, store: KnowledgeStore): Response {
  try {
    const id = new URL(request.url).searchParams.get('id');
    if (id !== null) {
      if (!store.get('asset', id)) return json({ message: '找不到资产。' }, 404);
      return json(assetHistory(store, id));
    }
    return json(store.listDocumentsWithMetadata('asset').map(({
      document: { id, table_name, kind, database, display_name, description, status }, updatedAt,
    }) => ({ id, table_name, kind, database, display_name, description, status, updated_at: updatedAt }) as AssetSummary));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

async function assetValidationRequest(request: Request, store: KnowledgeStore): Promise<Response> {
  if (!isJsonRequest(request)) return json({ message: '需要 JSON 校验请求。' }, 415);
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || !('after' in body) ||
      ('assetId' in body && (typeof body.assetId !== 'string' || !body.assetId.trim())) ||
      !Object.keys(body).every((key) => key === 'assetId' || key === 'after')) {
    return json({ message: '资产校验请求无效。' }, 400);
  }
  try {
    store.validateAssetDraft('assetId' in body ? body.assetId as string : undefined, body.after);
    return json({ ok: true });
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

function changeSummary(record: ChangeRecord): WorkbenchChangeSummary {
  const { id, operation, status, created_at, proposer, rationale, document } = record;
  const kind = record.workflow === 'lineage-attachment' ? 'lineage-attachment'
    : record.workflow === 'document-maintenance' ? 'document-maintenance'
    : record.workflow === 'knowledge-edit' ? 'knowledge-edit'
    : document.type !== 'asset' ? document.type
      : record.workflow === 'asset-edit' ? 'asset-edit'
        : isAssetImport(record) ? 'asset-import' : operation === 'create' ? 'asset' : 'asset-update';
  const memberTypes: WorkbenchChangeSummary['memberTypes'] = kind === 'asset-import' ? [
    ...((record.apply?.fields_after ?? record.import_fields)?.length ? ['field' as const] : []),
    ...((record.apply?.metrics_after ?? record.import_metrics)?.length ? ['metric' as const] : []),
  ] : undefined;
  return { id, kind, document, operation, status, created_at, proposer, rationale, memberTypes,
    ...(operation === 'delete' && { origin: record.origin }),
    ...(kind === 'asset-import' && record.review && { outcome: record.review.outcome }) };
}

function changesRequest(request: Request, store: KnowledgeStore): Response {
  try {
    const id = new URL(request.url).searchParams.get('id');
    if (id !== null) {
      const record = store.getWorkbenchChangeDetail(id);
      if (record?.operation === 'delete' && record.status === 'pending') {
        const { change, diagnostics } = store.getKnowledgeChange(id);
        return json({ ...change, diagnostics: workbenchDiagnostics(diagnostics) });
      }
      return record ? json(record) : json({ message: '找不到变更记录。' }, 404);
    }
    return json(store.listWorkbenchChanges().map(changeSummary));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

function isKnowledgeKind(value: unknown): value is KnowledgeObjectKind {
  return KNOWLEDGE_OBJECT_KINDS.some((kind) => kind === value);
}

async function maintenanceRequest(request: Request, store: KnowledgeStore): Promise<Response> {
  const invalid = () => json({ message: '维护请求无效。' }, 400);
  try {
    const params = new URL(request.url).searchParams;
    if (request.method === 'GET') {
      const kind = params.get('kind');
      const documentId = params.get('documentId');
      const tableName = params.get('tableName');
      if (!(kind === 'asset' || isKnowledgeKind(kind)) || !documentId?.trim() ||
          (tableName !== null && (kind !== 'asset' || !tableName.trim()))) return invalid();
      const preview = store.previewMaintenance({ kind, documentId,
        ...(tableName === null ? {} : { target: { tableName, database: params.get('database') ?? '' } }) });
      return json({ ...preview, blockers: preview.blockers.map(({ source, ...blocker }) => ({ ...blocker, source: basename(source) })) });
    }
    if (!isJsonRequest(request)) return json({ message: '需要 JSON 维护请求。' }, 415);
    const body = await request.json().catch(() => undefined) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || typeof body.id !== 'string' || !changeId.test(body.id)) return invalid();
    if (Object.keys(body).length === 1) return json(store.resumeMaintenance(body.id));
    if (isReviewRequest(body)) {
      return json(store.reviewDeletion(body.id, { by: owner, note: body.note },
        body.decision === 'approve' ? 'approved' : 'rejected'));
    }
    const { id, kind, documentId, revision, reason, target } = body;
    if (!Object.keys(body).every((key) => ['id', 'kind', 'documentId', 'revision', 'reason', 'target'].includes(key)) ||
        !(kind === 'asset' || isKnowledgeKind(kind)) || typeof documentId !== 'string' || !documentId.trim() ||
        typeof revision !== 'string' || !/^[a-f0-9]{64}$/u.test(revision) ||
        (reason !== undefined && (typeof reason !== 'string' || !reason.trim())) ||
        (target === undefined && reason === undefined)) return invalid();
    let identity: MaintenanceRequest['target'];
    if (target !== undefined) {
      if (kind !== 'asset' || typeof target !== 'object' || target === null ||
          !Object.keys(target).every((key) => key === 'tableName' || key === 'database') ||
          !('tableName' in target) || typeof target.tableName !== 'string' || !target.tableName.trim() ||
          !('database' in target) || typeof target.database !== 'string') return invalid();
      identity = { tableName: target.tableName, database: target.database };
    }
    return json(store.applyMaintenance({ id, kind, documentId, revision, reason, target: identity, by: owner }));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

function knowledgeObjectUsage(store: KnowledgeStore, kind: KnowledgeObjectKind): Map<string, KnowledgeObjectUsage[]> {
  const usage = new Map<string, KnowledgeObjectUsage[]>();
  if (kind === 'domain') return usage;
  const key = kind === 'field' ? 'field_id' : 'metric_id';
  for (const { id: assetId, display_name, table_name, columns } of store.list('asset')) {
    if (!Array.isArray(columns) || typeof assetId !== 'string') continue;
    for (const column of columns) {
      const id = column[key];
      if (typeof id !== 'string') continue;
      const binding = { assetId, assetName: String(display_name ?? table_name ?? assetId), column: String(column.name) };
      const bindings = usage.get(id);
      if (bindings) bindings.push(binding);
      else usage.set(id, [binding]);
    }
  }
  return usage;
}

async function knowledgeObjectsRequest(request: Request, store: KnowledgeStore): Promise<Response> {
  try {
    if (request.method === 'GET') {
      const query = new URL(request.url).searchParams;
      const kind = query.get('kind');
      if (!isKnowledgeKind(kind)) return json({ message: '知识对象类型无效。' }, 400);
      const id = query.get('id');
      if (id !== null) {
        if (query.get('exists') === '1') return store.hasPublishedObject(kind, id)
          ? json({ exists: true }) : json({ message: '找不到知识对象。' }, 404);
        const structure = kind === 'metric' ? store.getMetricStructure(id) : undefined;
        const document = structure ? { ...structure.document } : store.get(kind, id);
        if (!document) return json({ message: '找不到知识对象。' }, 404);
        const history = store.listDocumentHistory(kind, id).map(changeSummary);
        const usage = knowledgeObjectUsage(store, kind).get(id) ?? [];
        const metricStructure = structure && {
          issues: structure.issues, nodes: structure.nodes, edges: structure.edges, used_by: structure.used_by,
          inferred_parents: structure.inferred_parents, inferred_children: structure.inferred_children,
        };
        return json({ document, history, editId: generateUlid(Date.now()), usage, metricStructure } satisfies KnowledgeObjectDetail);
      }
      if (query.get('draft') === '1') {
        const now = Date.now();
        return json({ editId: generateUlid(now), documentId: generateUlid(now) });
      }
      const usage = kind === 'field' ? knowledgeObjectUsage(store, kind) : undefined;
      const entries = kind === 'metric' ? store.listMetricDocumentsWithMetadata() : store.listDocumentsWithMetadata(kind);
      return json(entries.map(({ document, updatedAt }): KnowledgeObjectSummary => ({
        document, updated_at: updatedAt, usage_count: usage ? usage.get(String(document.id))?.length ?? 0 : undefined,
      })));
    }
    if (!isJsonRequest(request)) return json({ message: '需要 JSON 编辑请求。' }, 415);
    const body: unknown = await request.json().catch(() => undefined);
    if (typeof body !== 'object' || body === null || !('kind' in body) || !isKnowledgeKind(body.kind) ||
        !('id' in body) || typeof body.id !== 'string' || !changeId.test(body.id)) {
      return json({ message: '知识对象编辑请求无效。' }, 400);
    }
    if (Object.keys(body).length === 2) return json(store.resumeKnowledgeEdit(body.kind, body.id));
    const note = 'note' in body ? body.note : undefined;
    if (!Object.keys(body).every((key) => ['kind', 'id', 'documentId', 'before', 'after', 'note'].includes(key)) ||
        !('documentId' in body) || typeof body.documentId !== 'string' || !changeId.test(body.documentId) ||
        !('after' in body) || (note !== undefined && (typeof note !== 'string' || !note.trim()))) {
      return json({ message: '知识对象编辑请求无效。' }, 400);
    }
    return json(store.editKnowledgeObject({ kind: body.kind, id: body.id, documentId: body.documentId,
      before: 'before' in body ? body.before : undefined, after: body.after, by: owner, note }));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

async function metricMatchRequest(request: Request, store: KnowledgeStore): Promise<Response> {
  if (!isJsonRequest(request)) return json({ message: '需要 JSON 口径匹配请求。' }, 415);
  const body: unknown = await request.json().catch(() => undefined);
  const editingId = body && typeof body === 'object' && 'editing_id' in body ? body.editing_id : undefined;
  if (!body || typeof body !== 'object' || !('draft' in body) ||
      !Object.keys(body).every((key) => key === 'draft' || key === 'editing_id') ||
      (editingId !== undefined && (typeof editingId !== 'string' || !changeId.test(editingId)))) {
    return json({ message: '指标口径匹配请求无效。' }, 400);
  }
  try {
    return json(metricMatchReceipt(store, body.draft, editingId));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

async function knowledgeValidationRequest(request: Request, store: KnowledgeStore): Promise<Response> {
  if (!isJsonRequest(request)) return json({ message: '需要 JSON 校验请求。' }, 415);
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || !('kind' in body) || !isKnowledgeKind(body.kind) ||
      !('documentId' in body) || typeof body.documentId !== 'string' || !changeId.test(body.documentId) ||
      !('after' in body) || !Object.keys(body).every((key) => ['kind', 'documentId', 'before', 'after'].includes(key))) {
    return json({ message: '知识对象校验请求无效。' }, 400);
  }
  try {
    store.validateKnowledgeDraft(body.kind, body.documentId, body.after, 'before' in body ? body.before : undefined);
    return json({ ok: true });
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

const batchId = /^[a-f0-9]{64}$/u;

async function proposalBatchRequest(request: Request, store: KnowledgeStore, ctx: Context): Promise<Response> {
  try {
    if (request.method === 'GET') {
      const id = new URL(request.url).searchParams.get('id');
      if (id === null) return json(store.listProposalBatches());
      const batch = store.getProposalBatch(id);
      return batch ? json(batch) : json({ message: '找不到批量提案。' }, 404);
    }
    if (!isJsonRequest(request)) return json({ message: '需要 JSON 请求。' }, 415);
    const body: unknown = await request.json().catch(() => undefined);
    if (!body || typeof body !== 'object' || Object.keys(body).length !== 2 ||
        !('id' in body) || typeof body.id !== 'string' || !batchId.test(body.id) ||
        !('key' in body) || typeof body.key !== 'string' || !body.key.trim() || body.key.length > 128) {
      return json({ message: '批次条目重试请求无效。' }, 400);
    }
    const session = store.unmarkedUserSession(body.id, body.key);
    const header = session ? (await ctx.get('sessionPersistence')?.stat(SessionId(session)).catch(() => undefined))?.header : undefined;
    const verified = header && header.agentPreset !== 'semantic-builder' && (header.origin !== 'subagent' || header.agentPreset)
      ? header.id : undefined;
    return json(store.retryProposalBatchItem(body.id, body.key, verified));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

async function autoReviewPolicyRequest(request: Request, store: KnowledgeStore): Promise<Response> {
  try {
    if (request.method === 'GET') return json(store.getAutoReviewPolicy());
    if (!isJsonRequest(request)) return json({ message: '需要 JSON 请求。' }, 415);
    const body: unknown = await request.json().catch(() => undefined);
    if (!body || typeof body !== 'object' || Object.keys(body).length !== 2 || !('scope' in body) ||
        !('version' in body) || (body.version !== null && (typeof body.version !== 'string' || !changeId.test(body.version)))) {
      return json({ message: '自动审批设置请求无效。' }, 400);
    }
    return json(store.saveAutoReviewPolicy(body.scope, body.version, { by: owner, owner: true }));
  } catch (error) {
    return storageFailure(error, request.method);
  }
}

function registerEvaluation(ctx: Context, writes: EvaluationWrites, home: string, catalogRoot: string, schemaDir: string, sqliteWorker: URL) {
  const reports = new BatchReportReader(new URL('./evaluation-report-worker.js', import.meta.url));
  configureEvaluationSQLiteWorker(sqliteWorker);
  const registry = join(home, 'semantic-evaluation.json');
  const replayRoot = join(home, 'semantic-eval-replay');
  async function archiveSession({ id, createdAt, events }: AnswerSession, reuse = false) {
    const persistence = ctx.get('sessionPersistence');
    const workspaces = ctx.get('workspaceRegistry');
    if (!persistence || !workspaces) throw new Error('DSH session archive unavailable');
    if (reuse && await persistence.stat(id)) {
      const handle = await persistence.open(id, 'read');
      try {
        if (handle.header.cwd !== replayRoot || handle.header.isSeeded ||
            !workspaces.archivedSessionIds.includes(id) ||
            !matchesReview((await handle.read()).events, events)) throw new Error('Invalid review replay');
      } finally { await handle.close(); }
      return;
    }
    const handle = await persistence.create({ id, createdAt, version: SESSION_FORMAT_VERSION, isSeeded: false,
      cwd: replayRoot });
    try {
      await workspaces.archiveSession(id);
      await handle.append(events);
    } finally { await handle.close(); }
  }
  const dshModels = new DshEvaluationModels(() => ctx.get('llm'), () => ctx.get('settings'), archiveSession);
  let evaluationJobs: EvaluationJobs | undefined;
  let startup: Promise<void> | undefined;
  let evaluation = new EvaluationReader(undefined, undefined, reports);
  const activateEvaluation = async () => {
    if (startup) return startup;
    if (evaluationJobs?.available) return;
    startup = (async () => {
      if (evaluationJobs) await evaluationJobs.close();
      if (writes.stopping) return;
      evaluationJobs = new EvaluationJobs(registry, home, {
        worker: new URL('./evaluation-worker.js', import.meta.url), sqliteWorker, dshModels,
        catalogRoot, schemaDir,
      });
      evaluation = new EvaluationReader(registry, evaluationJobs, reports, async detail => {
        const replay = reviewSession(detail);
        await archiveSession(replay, true);
        return replay.id;
      });
      await evaluationJobs.ready;
    })().finally(() => { startup = undefined; });
    return startup;
  };
  if (existsSync(registry)) void activateEvaluation().catch(() => {});
  ctx.effect(() => async () => {
    await writes.close();
    await startup?.catch(() => {});
    await evaluationJobs?.close();
  });
  const settings = new EvaluationSettingsService(registry, home, dshModels, activateEvaluation);
  registerEvaluationControl(ctx, home, () => !startup && !evaluationJobs?.busy && writes.beginStop());
  ctx.connection.fetch.register({
    path: '/' + evaluationSettingsPath, methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: request => writes.request(request, () => settings.request(request)),
  });
  ctx.connection.fetch.register({
    path: '/' + evaluationPath, methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: async request => writes.request(request, () => request.method === 'POST' ? evaluation.operate(request) : evaluation.fetch(request)),
  });
}

export function apply(ctx: Context, config: Config): void {
  if (typeof config?.catalogRoot !== 'string' || !isAbsolute(config.catalogRoot)) {
    throw new Error('semantic-workbench requires an absolute catalogRoot');
  }
  const isEvaluation = isDatasetId(config.environment);
  const home = isEvaluation ? realpathSync.native(resolveDshHome()) : resolveDshHome();
  if (isEvaluation) {
    if (checkEvaluationHome(home) !== config.environment || join(home, 'knowledge') !== config.catalogRoot) {
      throw new Error('数据集或知识目录与评测实例不匹配。');
    }
  } else checkFormalPaths(home, config.catalogRoot);
  const schemaDir = fileURLToPath(new URL('./schema/', import.meta.url));
  const store = new KnowledgeStore(config.catalogRoot, { bundle: loadSchemaBundle(schemaDir) });
  const sqliteWorker = new URL('./sqlite-worker.js', import.meta.url);
  ctx.connection.fetch.register({
    path: '/' + environmentPath, methods: ['GET'], requestBody: 'buffered',
    fetch: async () => json({ environment: isEvaluation ? config.environment : 'formal' }),
  });
  const writes = new EvaluationWrites();
  if (isEvaluation) {
    restrictEvaluationAgents(ctx, home);
    registerEvaluation(ctx, writes, home, store.catalogRoot, schemaDir, sqliteWorker);
  } else registerEnvironmentList(ctx);
  const sqlite = new SQLiteSources(join(home, 'semantic-sqlite-source.json'), sqliteWorker, isEvaluation ? evaluationSourceScope(home) : undefined);
  if (isEvaluation) void writes.run(() => restoreDocuments(home, sqlite))
    .catch(error => console.warn('维护资料准备失败', error.message));
  ctx.connection.fetch.register({
    path: '/' + sqlitePath, methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: (request) => writes.request(request, () => sqliteRequest(request, sqlite, isEvaluation ? home : undefined)),
  });
  const batches = new Map();
  const targets = new SQLiteTargets(sqlite, batches);
  const defaults = new Map(defaultSkillIds
    .map((id) => [id, readFileSync(new URL('./skills/' + id + '.md', import.meta.url), 'utf8')]));
  ctx.provide('semanticInstance', {
    managedSkillProvider,
    resolveKnowledgeId: store.resolveKnowledgeId.bind(store),
    delegatedTask: (exec: Parameters<typeof delegatedTask>[0], id: string) => delegatedTask(exec, id, ctx.get('sessionQuery')),
    sourceRevision: () => isEvaluation ? documentRevision(home)
      : String(statSync(join(home, 'semantic-sqlite-source.json'), { throwIfNoEntry: false })?.mtimeMs ?? 'unconfigured'),
    currentSnapshot: (id: string) => sqlite.currentSnapshotId(id),
    changeSummary: maintenanceSummaryTool(store, () => ctx.get('sessionQuery')),
    isEvaluation, summary: instanceSummary(store.catalogRoot, store, sqlite), builderTools, batches, targets,
  });
  const sqliteDefinitions = sqliteTools(sqlite, { workbench: true, targets });
  for (const tool of sqliteDefinitions) ctx.tools.register(tool);
  const queries: QueryEvidenceHost = {
    sources: sqlite, sessions: () => ctx.get('sessionQuery'),
    userEvidenceGuard: session => batches.get(session)?.canCiteUser,
    guard: (exec, args) => ctx.tools.checkGuards({ ...exec, arguments: args })?.reason,
    allowed: (exec, database_id) => !ctx.tools.checkGuards({ ...exec, name: 'query_sqlite', arguments: { database_id } }) &&
      sqliteDefinitions.some(tool => tool.name === 'query_sqlite' &&
        ctx.tools.executable(tool.name, exec.agent, exec.toolSet) === tool),
  };

  ctx.inject(['skills'], (scope) => {
    const skills = new ManagedSkills(join(resolveDshHome(), 'semantic-skills'), defaults);
    const invalidate = registerManagedSkills(scope.skills, skills);
    scope.on('session/event', (_session, event) => {
      if (event.type === 'turn/start') invalidate();
    });
    scope.connection.fetch.register({
      path: '/' + managedSkillsPath, methods: ['GET', 'POST'], requestBody: 'buffered',
      fetch: (request) => writes.request(request, () => managedSkillsRequest(request, skills, () => {
        invalidate();
        // RC.5's native composer refreshes its cached slash catalog on this forwarded plugin event.
        scope.emit('plugin-manager/changed', { reason: 'plugin' });
      })),
    });
  });

  ctx.tools.register(writes.tool(assetProposalTool(store, queries)));
  ctx.tools.register(writes.tool(proposalBatchTool(store, queries,
    isEvaluation ? new URL('./proposal-batch-worker.js', import.meta.url) : undefined)));
  ctx.tools.register(writes.tool(metricProposalTool(store, queries)));
  for (const kind of ['field', 'domain'] as const) ctx.tools.register(writes.tool(knowledgeProposalTool(store, kind, queries)));
  for (const tool of knowledgeDiscoveryTools(store, queries)) ctx.tools.register(tool);
  for (const [kind, path] of [['asset', assetCreationsPath], ['asset-update', assetUpdatesPath],
    ['metric', metricProposalsPath], ['field', knowledgeProposalPaths.field], ['domain', knowledgeProposalPaths.domain]] as const) {
    ctx.connection.fetch.register({
      path: `/${path}`,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: (request) => writes.request(request, () => reviewRequest(request, store, kind)),
    });
  }
  ctx.connection.fetch.register({
    path: `/${assetEditsPath}`,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: (request) => writes.request(request, () => assetEditRequest(request, store)),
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
  for (const [path, handler] of [[proposalBatchesPath, proposalBatchRequest], [autoReviewPolicyPath, autoReviewPolicyRequest],
    [assetImportsPath, assetImportRequest], [lineageAttachmentsPath, lineageAttachmentRequest]] as const) {
    ctx.connection.fetch.register({
      path: `/${path}`, methods: ['GET', 'POST'], requestBody: 'buffered',
      fetch: (request) => writes.request(request, () => handler(request, store, ctx)),
    });
  }
  ctx.connection.fetch.register({
    path: `/${maintenancePath}`,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: (request) => writes.request(request, () => maintenanceRequest(request, store)),
  });
  ctx.connection.fetch.register({
    path: `/${knowledgeObjectsPath}`,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: (request) => writes.request(request, () => knowledgeObjectsRequest(request, store)),
  });
  ctx.connection.fetch.register({
    path: `/${knowledgeObjectValidationPath}`,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: (request) => knowledgeValidationRequest(request, store),
  });
  ctx.connection.fetch.register({
    path: `/${metricMatchPath}`,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: (request) => metricMatchRequest(request, store),
  });
}
