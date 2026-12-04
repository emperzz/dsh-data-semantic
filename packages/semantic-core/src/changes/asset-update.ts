import { isDeepStrictEqual } from "node:util";
import { IDENTITY_KEYS } from "./keys.ts";
import { applyDimensionPatch } from "./proposal-keys.ts";
import type { ChangeApply, ChangeEvidence, ChangeRecord, ProposalMap } from "./types.ts";

export interface AssetUpdateInput {
  assetId: string;
  proposal: unknown;
  proposer: string;
  rationale: string;
  evidence?: ChangeEvidence[];
  dshSessionId: string;
}

export interface AssetEditInput {
  id: string;
  assetId: string;
  before: unknown;
  after: unknown;
  by: string;
  note?: string;
}

export interface AssetUpdateRecord extends ChangeRecord {
  document: { type: "asset"; id: string };
  operation: "update";
  origin: "agent";
  proposal: ProposalMap;
  proposal_base: ProposalMap;
  rationale: string;
  dsh_session_id: string;
}

export type AssetEditRecord = ChangeRecord & {
  document: { type: "asset"; id: string };
  origin: "human";
  workflow: "asset-edit";
  status: "applying" | "applied";
} & (
  { operation: "update"; apply: ChangeApply & { before: ProposalMap } } |
  { operation: "create"; apply: ChangeApply & { before?: never } }
);

export function isAssetUpdateRecord(record: ChangeRecord): boolean {
  return record.document?.type === "asset" && record.operation === "update";
}

export function isAssetUpdateProposal(record: ChangeRecord): record is AssetUpdateRecord {
  return isAssetUpdateRecord(record) && record.origin === "agent" && record.proposal_base !== undefined;
}

export function isAssetEdit(record: ChangeRecord): record is AssetEditRecord {
  return record.workflow === "asset-edit";
}

export function assetUpdateCandidate(record: AssetUpdateRecord): ProposalMap {
  return applyDimensionPatch(record.proposal_base, record.proposal);
}

export function changedAssetIdentity(before: ProposalMap, after: ProposalMap): string | undefined {
  return IDENTITY_KEYS.asset.find((key) => !isDeepStrictEqual(before[key], after[key]));
}
