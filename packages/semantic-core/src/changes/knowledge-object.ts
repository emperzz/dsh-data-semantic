import { isDeepStrictEqual } from "node:util";
import { applyDimensionPatch } from "./proposal-keys.ts";
import type { ChangeApply, ChangeEvidence, ChangeRecord, ProposalMap } from "./types.ts";

export const KNOWLEDGE_OBJECT_KINDS = ["field", "domain", "metric"] as const;
export type KnowledgeObjectKind = (typeof KNOWLEDGE_OBJECT_KINDS)[number];
export type KnowledgeProposalKind = Exclude<KnowledgeObjectKind, "metric">;

interface KnowledgeProposalMetadata {
  kind: KnowledgeProposalKind;
  proposer: string;
  rationale: string;
  evidence?: ChangeEvidence[];
  dshSessionId: string;
}

export type KnowledgeProposalInput = KnowledgeProposalMetadata & (
  | { operation: "create"; document: unknown }
  | { operation: "update"; documentId: string; proposal: unknown }
);

interface KnowledgeProposalFields extends ChangeRecord {
  document: { type: KnowledgeProposalKind; id: string };
  workflow: "knowledge-proposal";
  origin: "agent";
  proposal: ProposalMap;
  rationale: string;
  dsh_session_id: string;
}

export type KnowledgeProposalRecord = KnowledgeProposalFields & (
  | { operation: "create"; proposal_base?: never }
  | { operation: "update"; proposal_base: ProposalMap }
);

export interface KnowledgeEditInput {
  kind: KnowledgeObjectKind;
  id: string;
  documentId: string;
  before?: unknown;
  after: unknown;
  by: string;
  note?: string;
}

export interface KnowledgeEditRecord extends ChangeRecord {
  document: { type: KnowledgeObjectKind; id: string };
  workflow: "knowledge-edit";
  origin: "human";
  operation: "create" | "update";
  status: "applying" | "applied";
  apply: ChangeApply;
}

export function isKnowledgeProposal(record: ChangeRecord): record is KnowledgeProposalRecord {
  return record.workflow === "knowledge-proposal";
}

export function isKnowledgeEdit(record: ChangeRecord): record is KnowledgeEditRecord {
  return record.workflow === "knowledge-edit";
}

export function knowledgeProposalCandidate(record: KnowledgeProposalRecord): ProposalMap {
  return record.operation === "create" ? record.proposal : applyDimensionPatch(record.proposal_base, record.proposal);
}

export function matchesKnowledgeProposalSnapshots(record: KnowledgeProposalRecord, snapshots: ChangeApply): boolean {
  return record.review?.outcome === "approved" && !record.review.automatic &&
    snapshots.at === record.review.at && isDeepStrictEqual(snapshots.before, record.proposal_base) &&
    isDeepStrictEqual(snapshots.after, knowledgeProposalCandidate(record));
}

export function matchesKnowledgeEditSnapshots(record: KnowledgeEditRecord): boolean {
  const { before, after, at } = record.apply;
  return at === record.created_at && after.id === record.document.id &&
    (record.operation === "create" ? before === undefined :
      before?.id === record.document.id && before.schema_version === after.schema_version &&
      !isDeepStrictEqual(before, after));
}
