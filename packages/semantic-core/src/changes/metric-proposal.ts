import { isDeepStrictEqual } from "node:util";
import { applyDimensionPatch } from "./proposal-keys.ts";
import type { ChangeEvidence, ChangeRecord, ProposalMap } from "./types.ts";

interface MetricProposalMetadata {
  proposer: string;
  rationale: string;
  evidence?: ChangeEvidence[];
  dshSessionId: string;
}

export type MetricProposalInput = MetricProposalMetadata & (
  | { operation: "create"; metric: unknown }
  | { operation: "update"; metricId: string; proposal: unknown; before: unknown }
);

interface MetricProposalFields extends ChangeRecord {
  document: { type: "metric"; id: string };
  origin: "agent";
  proposal: ProposalMap;
  rationale: string;
  dsh_session_id: string;
}

export type MetricProposalRecord = MetricProposalFields & (
  | { operation: "create"; proposal_base?: never }
  | { operation: "update"; proposal_base: ProposalMap }
);

/** Select a validated record belonging to the independent metric workflow. */
export function isMetricProposal(record: ChangeRecord): record is MetricProposalRecord {
  return record.document.type === "metric" && record.origin === "agent" && record.operation !== "delete";
}

export function metricProposalCandidate(record: MetricProposalRecord): ProposalMap {
  if (record.operation === "create") return record.proposal;
  return applyDimensionPatch(record.proposal_base, record.proposal);
}

export function matchesMetricApproval(record: MetricProposalRecord, candidate: ProposalMap): boolean {
  return record.review?.outcome === "approved" &&
    record.apply?.at === record.review.at &&
    isDeepStrictEqual(record.apply?.before, record.proposal_base) &&
    isDeepStrictEqual(record.apply?.after, candidate);
}
