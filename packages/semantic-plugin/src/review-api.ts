import type { AssetCreationRecord } from 'dsh-semantic-core';

export const assetCreationsPath = 'api/semantic-workbench.asset-creations';

export type AssetCreationSummary = Pick<AssetCreationRecord, 'id' | 'document' | 'status' | 'created_at'>;
export type ReviewDecision = 'approve' | 'reject';

export interface ReviewRequest {
  id: string;
  decision: ReviewDecision;
  note?: string;
}
