import type { AssetCreationRecord, MetricProposalRecord } from 'dsh-semantic-core';

export const assetCreationsPath = 'api/semantic-workbench.asset-creations';
export const metricProposalsPath = 'api/semantic-workbench.metric-proposals';

export type AssetCreationSummary = Pick<AssetCreationRecord, 'id' | 'document' | 'status' | 'created_at'>;
export type MetricProposalSummary = Pick<MetricProposalRecord, 'id' | 'document' | 'status' | 'created_at' | 'operation'>;
export type MetricProposalDetail = MetricProposalRecord & { candidate: Record<string, unknown> };
export type ReviewDecision = 'approve' | 'reject';

export interface ReviewRequest {
  id: string;
  decision: ReviewDecision;
  note?: string;
}
