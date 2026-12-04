import { isDeepStrictEqual } from "node:util";
import { isPlainObject } from "../document.ts";
import { IDENTITY_KEYS } from "./keys.ts";
import { applyDimensionPatch } from "./proposal-keys.ts";
import type { ChangeApply, ChangeEvidence, ChangeRecord, ColumnConflict, ProposalMap } from "./types.ts";
import type { CatalogDiagnostic } from "../catalog/types.ts";
import type { AssetCreationReviewInput } from "./asset-creation.ts";

export interface AssetUpdateInput {
  assetId: string;
  proposal: unknown;
  proposer: string;
  rationale: string;
  evidence?: ChangeEvidence[];
  dshSessionId: string;
  columnPatch?: unknown;
  requestId?: string;
  replaces?: string;
  replacementBase?: unknown;
}

export type AssetUpdateActor = { by: string; owner: true } | { by: string; sessionId: string; owner?: never };
export type AssetUpdateApproval = AssetCreationReviewInput & {
  candidate?: unknown;
  draftBase?: unknown;
  basis?: string;
  requireBasis?: boolean;
};
export type AssetUpdateDiagnostic = CatalogDiagnostic & {
  columnConflict?: ColumnConflict;
};
export type AssetUpdatePreflight = {
  candidate?: ProposalMap;
  before?: ProposalMap;
  diagnostics: readonly AssetUpdateDiagnostic[];
  candidateSource?: string;
  edited?: boolean;
} & ({ ok: true; basis: string } | { ok: false; basis?: never });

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

export function sameAssetColumnOrder(before: ProposalMap, after: ProposalMap): boolean {
  const names = (columns: unknown) => Array.isArray(columns)
    ? columns.map((column: unknown) => isPlainObject(column) ? column.name : undefined)
    : undefined;
  return isDeepStrictEqual(names(before.columns), names(after.columns));
}
