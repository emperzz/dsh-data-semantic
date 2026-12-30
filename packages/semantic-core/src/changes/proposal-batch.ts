import type { JsonObject } from "../document.ts";
import type { KnowledgeBinding } from "../catalog/knowledge-references.ts";
import type { ChangeDocumentRef, ChangeStatus, RecordedChangeOperation } from "./types.ts";

export type ProposalBatchStatus = ChangeStatus | "failed" | "unsubmitted" | "automatic-applied";

export interface ProposalDiagnostic {
  code?: string;
  path?: string;
  relatedId?: string;
  message: string;
}

export interface ProposalWarning {
  code: "POSSIBLE_DUPLICATE";
  kind: ChangeDocumentRef["type"];
  candidateId: string;
  relatedId: string;
  changeId?: string;
  status: "published" | "pending" | "applying";
  similarity: number;
  message: string;
}

export interface ProposalBatchItem {
  key: string;
  status: ProposalBatchStatus;
  changeId?: string;
  document?: ChangeDocumentRef;
  name?: string;
  bindings?: KnowledgeBinding[];
  operation?: RecordedChangeOperation;
  diagnostics: ProposalDiagnostic[];
  warnings?: ProposalWarning[];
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
    fingerprint: string;
    /** For direct user evidence, false records an unrestricted submission. Older requests can omit it. */
    requiresSession?: boolean;
    bindings?: KnowledgeBinding[];
    changeId: string;
    accepted?: true;
    failure?: { diagnostics: ProposalDiagnostic[]; retryable: boolean };
    reviewDiagnostics?: ProposalDiagnostic[];
    warnings?: ProposalWarning[];
  }[];
}

export interface AutoReviewPolicyInput {
  enabled: boolean;
}

export interface AutoReviewPolicy extends AutoReviewPolicyInput {
  version: string | null;
  configuredBy?: string;
  configuredAt?: string;
}
