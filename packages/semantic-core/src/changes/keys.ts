import type { ChangeDocumentType } from "./types.ts";

/**
 * Immutable identity dimensions per document type.
 */
export const IDENTITY_KEYS = {
  asset: [
    "schema_version",
    "id",
    "kind",
    "table_name",
    "source_system",
    "database",
  ],
  field: ["schema_version", "id"],
  domain: ["schema_version", "id"],
  metric: ["schema_version", "id"],
} as const satisfies Record<ChangeDocumentType, readonly string[]>;

/**
 * Top-level dimensions an `update` proposal may change.
 *
 * These keys come from the pinned contract, excluding immutable identity fields.
 */
export const PROPOSAL_KEYS = {
  asset: [
    "display_name",
    "tags",
    "description",
    "domain",
    "business_process",
    "usage_notes",
    "columns",
    "grain",
    "grain_columns",
    "partitioning",
    "status",
    "refresh_frequency",
    "deprecated_at",
    "deprecation_reason",
    "replaced_by",
    "upstream",
    "known_issues",
    "quality_notes",
  ],
  field: [
    "name",
    "aliases",
    "description",
    "semantic_type",
    "enum_values",
  ],
  domain: [
    "title",
    "aliases",
    "summary",
    "status",
    "domain",
    "tags",
    "related_cards",
    "owner",
    "body",
  ],
  metric: [
    "name",
    "aliases",
    "description",
    "type",
    "calculation",
    "where",
    "parent_metric_ids",
    "formula",
  ],
} as const satisfies Record<ChangeDocumentType, readonly string[]>;
