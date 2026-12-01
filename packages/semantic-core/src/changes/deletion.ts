import { isCanonicalIdFileName } from "../fs/file-names.ts";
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

/** Validate a snapshot against its document schema. */
export function documentSnapshotErrors(
  type: ChangeDocumentType,
  bundle: SchemaBundle,
  document: unknown,
): ValidationError[] {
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
  return hasValidDeletionSnapshot(record, (type, document) => documentSnapshotErrors(type, bundle, document));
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
