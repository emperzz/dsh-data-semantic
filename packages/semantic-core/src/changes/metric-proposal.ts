import { isDeepStrictEqual } from "node:util";
import type { ChangeEvidence, ChangeRecord, ProposalMap } from "./types.ts";

interface MetricProposalMetadata {
  proposer: string;
  rationale: string;
  evidence?: ChangeEvidence[];
  dshSessionId: string;
}

export type MetricProposalInput = MetricProposalMetadata & (
  | { operation: "create"; metric: unknown }
  | { operation: "update"; metricId: string; proposal: unknown }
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
  return record.document.type === "metric" && record.origin === "agent";
}

export function metricProposalCandidate(record: MetricProposalRecord): ProposalMap {
  if (record.operation === "create") return record.proposal;
  return Object.fromEntries(Object.entries({ ...record.proposal_base, ...record.proposal })
    .filter(([, value]) => value !== null));
}

export function matchesMetricApproval(record: MetricProposalRecord, candidate: ProposalMap): boolean {
  return record.review?.outcome === "approved" && !record.review.automatic &&
    record.apply?.at === record.review.at &&
    isDeepStrictEqual(record.apply?.before, record.proposal_base) &&
    isDeepStrictEqual(record.apply?.after, candidate);
}
