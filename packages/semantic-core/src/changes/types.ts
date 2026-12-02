import type { MetricDocument } from "../metrics/metric.ts";

export type ChangeStatus =
  | "pending"
  | "applying"
  | "applied"
  | "rejected";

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

export interface ChangeEvidence {
  source: string;
  detail?: string;
  locator?: string;
}

export interface ChangeReview {
  by: string;
  at: string;
  outcome: ReviewOutcome;
  note?: string;
  /** True when the server applied the proposal without a human confirmation. */
  automatic?: boolean;
}

export interface ChangeApply {
  at: string;
  before?: Record<string, unknown>;
  after: Record<string, unknown>;
  fields_after?: ProposalMap[];
  metrics_after?: MetricDocument[];
  import_dependencies?: ImportDependency[];
}

export type ProposalMap = Record<string, unknown>;

export interface ImportDependency {
  type: "field" | "metric";
  id: string;
  name: string;
  hash: string;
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
  schema_version: "1.0";
  id: string;
  document: ChangeDocumentRef;
  operation: RecordedChangeOperation;
  status: ChangeStatus;
  origin: ChangeOrigin;
  proposal?: ProposalMap;
  column_patch?: AssetColumnChange[];
  import_fields?: ProposalMap[];
  import_metrics?: MetricDocument[];
  import_dependencies?: ImportDependency[];
  rationale?: string;
  evidence?: ChangeEvidence[];
  proposer: string;
  /**
   * Source agent thread, injected server-side by the in-process write path.
   * Absent on records predating the link and on HTTP-created proposals —
   * readers MUST treat it as optional, never require it.
   */
  thread?: string;
  /** Session identity supplied by DeepSeek Harness when the tool was executed. */
  dsh_session_id?: string;
  /**
   * Trusted host-bound tool call that produced this record and the item's
   * position in that call. Written before the receipt can be lost, so a
   * replayed batch can recover the original change id instead of resubmitting.
   */
  tool_call_id?: string;
  tool_item_index?: number;
  created_at: string;
  review?: ChangeReview;
  apply?: ChangeApply;
}
