import type { SQLiteResult, SQLiteValue } from "../sqlite/types.ts";
import type { MetricDocument } from "../metrics/metric.ts";
import type { LineageIntent } from "./lineage-attachment.ts";

export type ChangeStatus =
  | "pending"
  | "applying"
  | "applied"
  | "rejected"
  | "withdrawn"
  | "superseded";

export type ChangeOrigin = "human" | "agent";

export type ChangeOperation = "update" | "create";
export type RecordedChangeOperation = ChangeOperation | "delete";

export const CHANGE_DOCUMENT_TYPES = ["asset", "field", "domain", "metric"] as const;
export type ChangeDocumentType = (typeof CHANGE_DOCUMENT_TYPES)[number];

export type ReviewOutcome = "approved" | "approved_with_edits" | "rejected";

export interface ChangeDocumentRef {
  type: ChangeDocumentType;
  id: string;
}

export type QueryEvidence = {
  database_id: string;
  sql: string;
  max_rows?: number;
  snapshot_id: string;
} & (SQLiteResult | { pairs: [string, SQLiteValue][]; returned_rows: 1; truncated: false });

export interface ChangeEvidence {
  source: string;
  detail?: string;
  locator?: string;
  query_ref?: string;
  query?: QueryEvidence;
}

export interface ChangeReview {
  by: string;
  at: string;
  outcome: ReviewOutcome;
  note?: string;
  /** True when the server applied the proposal without a human confirmation. */
  automatic?: boolean;
  policy?: {
    version: string;
    configured_by: string;
    configured_at: string;
  };
}

export interface ChangeApply {
  at: string;
  before?: Record<string, unknown>;
  after: Record<string, unknown>;
  fields_after?: ProposalMap[];
  metrics_after?: MetricDocument[];
  import_dependencies?: ImportDependency[];
  import_targets?: ImportTarget[];
}

export type ProposalMap = Record<string, unknown>;

export interface ImportDependency {
  type: "field" | "metric";
  id: string;
  name: string;
  hash: string;
}

export interface ImportTarget {
  type: "field" | "metric" | "asset";
  id: string;
  file: string;
}

/** Column attributes are scalar in the schema; `null` means "absent". */
export type ScalarValue = string | boolean | null;

export interface ColumnConflict {
  name: string;
  property: string;
  /** Live value at review time; `null` when no single live value exists. */
  current?: ScalarValue;
  /** Value the proposal expected to replace. */
  before?: ScalarValue;
  /** Value the proposal wanted to write. */
  after?: ScalarValue;
}

export interface AssetColumnChange extends ColumnConflict {
  before: ScalarValue;
  after: ScalarValue;
}

export interface ChangeRecord {
  id: string;
  document: ChangeDocumentRef;
  operation: RecordedChangeOperation;
  status: ChangeStatus;
  origin: ChangeOrigin;
  workflow?: "asset-edit" | "knowledge-edit" | "knowledge-proposal" | "document-maintenance" | "asset-dependency-import" | "lineage-attachment";
  lineage_attachment?: LineageIntent;
  maintenance?: { source_file: string; source_revision: string; target_file?: string };
  proposal?: ProposalMap;
  proposal_base?: ProposalMap;
  column_patch?: AssetColumnChange[];
  request_id?: string;
  request_fingerprint?: string;
  candidate_ref?: string;
  replaces?: string;
  /** Derived from the successor record when reading a catalog. */
  superseded_by?: string;
  withdrawal?: { by: string; at: string; session_id?: string; note?: string };
  import_fields?: ProposalMap[];
  import_metrics?: MetricDocument[];
  import_dependencies?: ImportDependency[];
  rationale?: string;
  evidence?: ChangeEvidence[];
  proposer: string;
  /** Required for agent records and forbidden for human operations. */
  dsh_session_id?: string;
  created_at: string;
  review?: ChangeReview;
  apply?: ChangeApply;
}
