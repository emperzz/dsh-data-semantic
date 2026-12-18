import type { ChangeEvidence, ChangeRecord } from "./types.ts";

export interface AssetCreationInput {
  asset: unknown;
  proposer: string;
  rationale: string;
  evidence?: ChangeEvidence[];
  dshSessionId: string;
}

export interface AssetCreationReviewInput {
  by: string;
  note?: string;
}

export interface AssetCreationRecord extends ChangeRecord {
  document: { type: "asset"; id: string };
  operation: "create";
  origin: "agent";
  dsh_session_id: string;
  proposal: Record<string, unknown>;
  rationale: string;
}

/** The change schema is checked by the scanner before selecting this workflow. */
export function isAssetCreation(record: ChangeRecord): record is AssetCreationRecord {
  return record.document.type === "asset" && record.operation === "create" &&
    record.origin === "agent" && record.workflow === undefined;
}
