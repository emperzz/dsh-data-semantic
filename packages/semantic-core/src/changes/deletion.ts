import { isCanonicalIdFileName } from "../fs/file-names.ts";
import { HISTORICAL_MODEL_SCHEMA_VERSIONS } from "../contract.ts";
import type { ValidationError } from "../api-types.ts";
import type { SchemaBundle } from "../validation/types.ts";
import {
  validateDocument,
  validateDomainDocument,
  validateFieldDocument,
  validateMetricDocument,
} from "../validation/validate.ts";
import { documentIdOf } from "./rename-chain.ts";
import type { ChangeDocumentType, ChangeRecord } from "./types.ts";

/**
 * Settled records keep the contract version current when they were written.
 * Asset and field snapshots from the previous contract line are historical
 * facts and must not be re-judged against the current schema.
 */
const historicalModelVersions = new Set<string>(
  HISTORICAL_MODEL_SCHEMA_VERSIONS,
);
const HISTORICAL_DOCUMENT_VERSIONS: Partial<
  Record<ChangeDocumentType, ReadonlySet<string>>
> = {
  asset: historicalModelVersions,
  field: historicalModelVersions,
};

function isKnownHistoricalSnapshot(
  type: ChangeDocumentType,
  document: unknown,
): boolean {
  if (typeof document !== "object" || document === null) {
    return false;
  }
  const version = (document as { schema_version?: unknown }).schema_version;
  return (
    typeof version === "string" &&
    HISTORICAL_DOCUMENT_VERSIONS[type]?.has(version) === true
  );
}

/** Validate a snapshot against its document schema. */
export function documentSnapshotErrors(
  type: ChangeDocumentType,
  bundle: SchemaBundle,
  document: unknown,
  options: { allowHistorical?: boolean } = {},
): ValidationError[] {
  if (options.allowHistorical && isKnownHistoricalSnapshot(type, document)) {
    return [];
  }
  switch (type) {
    case "field": return validateFieldDocument(bundle, document).errors;
    case "domain": return validateDomainDocument(bundle, document).errors;
    case "metric": return validateMetricDocument(bundle, document).errors;
    default: return validateDocument(bundle, document).errors;
  }
}

/**
 * Shared snapshot judgment: the removed snapshot exists, belongs to the
 * record's document, and passes the caller's type validator. `checkChange`
 * injects its own validator so it can keep reporting detailed errors.
 */
export function hasValidDeletionSnapshot(
  record: ChangeRecord,
  validate: (
    type: ChangeDocumentType,
    document: Record<string, unknown>,
  ) => readonly unknown[],
): boolean {
  const before = record.apply?.before;
  return (
    before !== undefined &&
    documentIdOf(before) === record.document.id &&
    validate(record.document.type, before).length === 0
  );
}

/**
 * Snapshot validity only. Dependency analysis uses this: the change directory
 * already tolerates `.yml` names and reports the naming issue, so a stray
 * non-canonical delete must not turn an unrelated deletion into CHECK_FAILED.
 */
export function isDeletionSnapshotValid(
  record: ChangeRecord,
  bundle: SchemaBundle,
): boolean {
  return hasValidDeletionSnapshot(record, (type, document) =>
    documentSnapshotErrors(type, bundle, document, {
      allowHistorical: record.status === "applied",
    }),
  );
}

/**
 * Single source of truth for "this delete record is internally valid": the
 * file name is canonical and the removed snapshot is valid. Callers keep their
 * own record-level schema validation and status filters.
 */
export function isValidDeletionRecord(
  record: ChangeRecord,
  fileName: string,
  bundle: SchemaBundle,
): boolean {
  return (
    isCanonicalIdFileName(fileName, record.id) &&
    isDeletionSnapshotValid(record, bundle)
  );
}
