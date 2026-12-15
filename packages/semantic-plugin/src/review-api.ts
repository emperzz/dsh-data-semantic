import type {
  AssetCreationRecord, AssetUpdateDiagnostic, AssetUpdatePreflight, AssetUpdateRecord,
  KnowledgeObjectKind, KnowledgeProposalRecord, KnowledgeStore, MetricProposalRecord, ProposalBatchStatus,
} from 'dsh-semantic-core';
import type { metricMatchReceipt } from './knowledge-discovery-tools.ts';
export type { KnowledgeObjectKind } from 'dsh-semantic-core';

export const assetCreationsPath = 'api/semantic-workbench.asset-creations';
export const assetImportsPath = 'api/semantic-workbench.asset-imports';
export const lineageAttachmentsPath = 'api/semantic-workbench.lineage-attachments';
export const assetUpdatesPath = 'api/semantic-workbench.asset-updates';
export const assetEditsPath = 'api/semantic-workbench.asset-edits';
export const assetBindingsPath = 'api/semantic-workbench.asset-bindings';
export const assetValidationPath = 'api/semantic-workbench.asset-validation';
export const assetsPath = 'api/semantic-workbench.assets';
export const metricProposalsPath = 'api/semantic-workbench.metric-proposals';
export const changesPath = 'api/semantic-workbench.changes';
export const proposalBatchesPath = 'api/semantic-workbench.proposal-batches';
export const autoReviewPolicyPath = 'api/semantic-workbench.auto-review-policy';
export const proposalBatchLabels: Record<ProposalBatchStatus, string> = {
  unsubmitted: '待提交', failed: '失败', pending: '待审', applying: '待恢复', 'automatic-applied': '已自动应用',
  applied: '已批准', rejected: '已拒绝', withdrawn: '已撤回', superseded: '已替代',
};
export const maintenancePath = 'api/semantic-workbench.document-maintenance';
export const knowledgeObjectsPath = 'api/semantic-workbench.knowledge-objects';
export const knowledgeObjectValidationPath = 'api/semantic-workbench.knowledge-object-validation';
export const metricMatchPath = 'api/semantic-workbench.metric-match';
export type MetricMatch = ReturnType<typeof metricMatchReceipt>;
export type MetricStructure = Omit<NonNullable<ReturnType<KnowledgeStore['getMetricStructure']>>, 'document'>;
export const knowledgeProposalPaths = {
  field: 'api/semantic-workbench.field-proposals',
  domain: 'api/semantic-workbench.domain-proposals',
};

export const proposalPaths = { asset: assetCreationsPath, 'asset-update': assetUpdatesPath, metric: metricProposalsPath };
export type ChangeSource = keyof typeof proposalPaths | keyof typeof knowledgeProposalPaths | 'asset-edit' | 'knowledge-edit' | 'asset-import'
  | 'document-maintenance' | 'lineage-attachment';
export type ChangeSelection = `${ChangeSource}:${string}`;

export interface WorkbenchChangeSummary extends Pick<AssetHistoryEntry, 'id' | 'status' | 'created_at' | 'proposer' | 'rationale'> {
  kind: ChangeSource;
  document: { type: 'asset' | KnowledgeObjectKind; id: string };
  operation: 'create' | 'update' | 'delete';
  memberTypes?: ('field' | 'metric')[];
  outcome?: NonNullable<AssetHistoryEntry['review']>['outcome'];
}

export type AssetCreationSummary = Pick<AssetCreationRecord, 'id' | 'document' | 'status' | 'created_at'>;
export type AssetUpdateSummary = Pick<AssetUpdateRecord, 'id' | 'document' | 'status' | 'created_at' | 'operation'>;
export type AssetUpdateDetail = AssetUpdateRecord & { candidate: Record<string, unknown> };
export type MetricProposalSummary = Pick<MetricProposalRecord, 'id' | 'document' | 'status' | 'created_at' | 'operation'>;
export type MetricProposalDetail = MetricProposalRecord & { candidate: Record<string, unknown> };
export type KnowledgeProposalDetail = KnowledgeProposalRecord & { candidate: Record<string, unknown> };
export type ReviewDecision = 'approve' | 'reject';

export interface ReviewRequest {
  id: string;
  decision: ReviewDecision;
  note?: string;
}

export interface WorkbenchDiagnostic {
  code?: string;
  relatedId?: string;
  source?: string;
  path?: string;
  candidate?: boolean;
  message: string;
  columnConflict?: AssetUpdateDiagnostic['columnConflict'];
}

export type AssetUpdateCheck = Pick<AssetUpdatePreflight, 'before' | 'candidate' | 'edited'> & {
  diagnostics: WorkbenchDiagnostic[];
} & ({ ok: true; basis: string } | { ok: false; basis?: never });

export type AssetUpdateRequest = { id: string } & (
  { decision: 'preflight'; candidate?: unknown; draftBase?: unknown } |
  { decision: 'approve'; note?: string; candidate?: unknown; draftBase?: unknown; basis?: string } |
  { decision: 'reject' | 'withdraw'; note?: string } |
  { decision: 'replace'; requestId: string; rationale: string; proposal: unknown; before?: unknown }
);

export interface AssetEditorDetail {
  asset: Record<string, unknown>;
  editId: string;
  history: AssetHistoryEntry[];
}

export function isApplyingAssetEdit(entry: AssetHistoryEntry) {
  return entry.kind === 'asset-edit' && entry.status === 'applying';
}

export interface AssetSummary {
  id: string;
  table_name: string;
  kind: string;
  database?: string;
  display_name?: string;
  description?: string;
  status?: string;
  updated_at?: string;
}

export interface AssetBindingOption {
  id: string;
  name: string;
  usable: boolean;
  draft?: boolean;
}

export interface AssetBindings {
  fields: AssetBindingOption[];
  metrics: AssetBindingOption[];
}

export interface AssetHistoryEntry {
  id: string;
  kind: 'asset' | 'asset-update' | 'asset-edit' | 'asset-import' | 'document-maintenance' | 'lineage-attachment';
  operation?: 'create' | 'update' | 'delete';
  status: AssetUpdateRecord['status'];
  created_at: string;
  proposer: string;
  rationale?: string;
  review?: AssetUpdateRecord['review'];
}

export interface KnowledgeObjectSummary {
  document: Record<string, unknown>;
  updated_at?: string;
  usage_count?: number;
}

export interface KnowledgeObjectUsage {
  assetId: string;
  assetName: string;
  column: string;
}

export interface KnowledgeObjectDetail {
  document: Record<string, unknown>;
  metricStructure?: MetricStructure;
  editId: string;
  history: WorkbenchChangeSummary[];
  usage: KnowledgeObjectUsage[];
}
