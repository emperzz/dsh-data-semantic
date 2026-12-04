
import type { CatalogEntry } from "../catalog/scan.ts";
import type { CatalogRuleDiagnostic } from "../catalog/types.ts";
import { buildEntryIndex, findDuplicateEntry } from "../fs/entry-index.ts";
import type { SchemaBundle } from "../validation/types.ts";
import { checkChange } from "./checks.ts";
import { documentSnapshotErrors, isValidDeletionRecord } from "./deletion.ts";
import { maintenanceSnapshotMatches, maintenanceTargetFile, isMaintenanceRecord } from "./document-maintenance.ts";
import { isCanonicalIdFileName } from "../fs/file-names.ts";
import { collectRenameEdges, findHistoryDeletion, resolveDocumentId } from "./rename-chain.ts";
import type { ChangeDocumentType, ChangeRecord } from "./types.ts";

export function validHistoryEdges(entries: CatalogEntry[], bundle: SchemaBundle) {
  return collectRenameEdges(entries.flatMap(({ document, schemaValid, fileName }) => {
    const record = document as unknown as ChangeRecord;
    if (!schemaValid || !isCanonicalIdFileName(fileName, record.id) || record.operation !== "update" ||
        record.status !== "applied" || !record.apply?.before || record.apply.before.id === record.apply.after.id ||
        record.document.id !== record.apply.after.id ||
        documentSnapshotErrors(record.document.type, bundle, record.apply.after).length) return [];
    if (isMaintenanceRecord(record) && (!maintenanceSnapshotMatches(record) ||
      record.maintenance.target_file !== maintenanceTargetFile(record.apply.after, record.maintenance.source_file) ||
      documentSnapshotErrors(record.document.type, bundle, record.apply.before).length)) return [];
    return [record];
  }));
}

export function validHistoryDeletions(entries: CatalogEntry[], bundle: SchemaBundle) {
  return entries.flatMap(({ document, schemaValid, fileName }) => {
    const record = document as unknown as ChangeRecord;
    return schemaValid && record.operation === "delete" && record.status === "applied" &&
      isValidDeletionRecord(record, fileName, bundle) &&
      (!isMaintenanceRecord(record) || maintenanceSnapshotMatches(record)) ? [record] : [];
  }).sort((left, right) =>
    Date.parse(left.created_at) - Date.parse(right.created_at) || left.id.localeCompare(right.id));
}

export function checkChangeCatalog(
  entries: CatalogEntry[],
  bundle: SchemaBundle,
  targetIds: Record<ChangeDocumentType, ReadonlySet<string>>,
): CatalogRuleDiagnostic[] {
  const diagnostics: CatalogRuleDiagnostic[] = [];
  const byId = buildEntryIndex(entries, (entry) => entry.id);
  const validRecords = entries.filter((entry) => entry.schemaValid).map((entry) => ({
    entry, record: entry.document as unknown as ChangeRecord,
  }));
  const renameEdges = validHistoryEdges(entries, bundle);
  const deletions = validHistoryDeletions(entries, bundle);

  for (const entry of entries) {
    const duplicate = findDuplicateEntry(byId, entry.id, entry.fileName);
    if (duplicate) {
      diagnostics.push({
        kind: "change", source: entry.source, code: "CHANGE_DUPLICATE_ID", path: "/id",
        message: "Duplicate change id, also declared in " + duplicate.fileName,
      });
    }
  }

  for (const { entry, record } of validRecords) {
    const errors = checkChange(record, {
      fileName: entry.fileName,
      hasLaterDeletion: (historical) => findHistoryDeletion(renameEdges, deletions, historical) !== undefined,
      documentExists(type, id, referencedAt, recordId, resolveRenames) {
        const currentId = resolveRenames
          ? resolveDocumentId(renameEdges, type, id, referencedAt, recordId)
          : id;
        return targetIds[type].has(currentId);
      },
      validateSnapshot: (type, document) => documentSnapshotErrors(type, bundle, document),
    });
    diagnostics.push(...errors.map((error) => ({ ...error, kind: "change" as const, source: entry.source })));
  }
  return diagnostics;
}
