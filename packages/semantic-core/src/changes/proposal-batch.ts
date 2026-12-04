import type { JsonObject } from "../document.ts";
import type { ChangeDocumentRef, ChangeStatus } from "./types.ts";

export type ProposalBatchStatus = ChangeStatus | "failed" | "unsubmitted" | "automatic-applied";

export interface ProposalDiagnostic {
  code?: string;
  path?: string;
  message: string;
}

export interface ProposalBatchItem {
  key: string;
  status: ProposalBatchStatus;
  changeId?: string;
  document?: ChangeDocumentRef;
  operation?: "create" | "update";
  diagnostics: ProposalDiagnostic[];
  retryable: boolean;
}

export interface ProposalBatchResult {
  id: string;
  requestId: string;
  sessionId: string;
  createdAt: string;
  counts: Partial<Record<ProposalBatchStatus, number>>;
  items: ProposalBatchItem[];
}

export interface StoredProposalBatch {
  id: string;
  requestId: string;
  sessionId: string;
  createdAt: string;
  entries: {
    key: string;
    input: JsonObject;
    changeId: string;
    accepted?: true;
    failure?: { diagnostics: ProposalDiagnostic[]; retryable: boolean };
    reviewDiagnostics?: ProposalDiagnostic[];
  }[];
}

export interface AutoReviewPolicyInput {
  enabled: boolean;
  operation: "update";
  assetIds: string[];
  dimensions: string[];
}

export interface AutoReviewPolicy extends AutoReviewPolicyInput {
  version: string | null;
  configuredBy?: string;
  configuredAt?: string;
}
