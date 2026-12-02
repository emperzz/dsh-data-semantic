import type { AssetCreationRecord, AssetEditRecord, AssetUpdateRecord, MetricProposalRecord } from 'dsh-semantic-core';

export const assetCreationsPath = 'api/semantic-workbench.asset-creations';
export const assetUpdatesPath = 'api/semantic-workbench.asset-updates';
export const assetEditsPath = 'api/semantic-workbench.asset-edits';
export const metricProposalsPath = 'api/semantic-workbench.metric-proposals';

export type AssetCreationSummary = Pick<AssetCreationRecord, 'id' | 'document' | 'status' | 'created_at'>;
export type AssetUpdateSummary = Pick<AssetUpdateRecord, 'id' | 'document' | 'status' | 'created_at' | 'operation'>;
export type AssetUpdateDetail = AssetUpdateRecord & { candidate: Record<string, unknown> };
export type MetricProposalSummary = Pick<MetricProposalRecord, 'id' | 'document' | 'status' | 'created_at' | 'operation'>;
export type MetricProposalDetail = MetricProposalRecord & { candidate: Record<string, unknown> };
export type ReviewDecision = 'approve' | 'reject';

export interface ReviewRequest {
  id: string;
  decision: ReviewDecision;
  note?: string;
}

export interface AssetEditorDetail {
  asset: Record<string, unknown>;
  editId: string;
  edits: AssetEditRecord[];
}
