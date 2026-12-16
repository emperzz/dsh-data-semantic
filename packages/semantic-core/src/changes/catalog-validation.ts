
import type { CatalogEntry } from "../catalog/scan.ts";
import type { CatalogRuleDiagnostic } from "../catalog/types.ts";
import { buildEntryIndex, findDuplicateEntry } from "../fs/entry-index.ts";
import type { SchemaBundle } from "../validation/types.ts";
import { checkChange } from "./checks.ts";
import { documentSnapshotErrors, isValidDeletionRecord } from "./deletion.ts";
import { maintenanceSnapshotMatches, maintenanceTargetFile, isMaintenanceRecord } from "./document-maintenance.ts";
import { isCanonicalIdFileName } from "../fs/file-names.ts";
import { findHistoryDeletion, resolveDocumentId, type RenameEdge } from "./rename-chain.ts";
import type { ChangeDocumentType, ChangeRecord } from "./types.ts";

export function validHistoryEdges(entries: CatalogEntry[], status: "applied" | "applying" = "applied"): RenameEdge[] {
  return entries.flatMap(({ document, schemaValid, fileName }) => {
    const record = document as unknown as ChangeRecord;
    if (!schemaValid || !isMaintenanceRecord(record) || record.operation !== "update" ||
        record.status !== status || !isCanonicalIdFileName(fileName, record.id) ||
        !maintenanceSnapshotMatches(record) ||
        record.maintenance.target_file !== maintenanceTargetFile(record.apply.after, record.maintenance.source_file)) return [];
    return [{ type: record.document.type, from: String(record.apply.before.id), to: record.document.id,
      at: record.apply.at, recordId: record.id }];
  });
}

export function validHistoryDeletions(entries: CatalogEntry[], bundle: SchemaBundle, discovery = false) {
  return entries.flatMap(({ document, schemaValid, fileName }) => {
    const record = document as unknown as ChangeRecord;
    return schemaValid && record.operation === "delete" &&
      (record.status === "applied" || (discovery && record.status === "applying" && isMaintenanceRecord(record))) &&
      isValidDeletionRecord(record, fileName, bundle) &&
      (!isMaintenanceRecord(record) || maintenanceSnapshotMatches(record)) ? [record] : [];
  }).sort((left, right) =>
    Date.parse(left.created_at) - Date.parse(right.created_at) || left.id.localeCompare(right.id));
}

export function checkChangeCatalog(
  entries: CatalogEntry[],
  bundle: SchemaBundle,
  targetIds: Record<ChangeDocumentType, ReadonlySet<string>>,
  discovery = false,
): CatalogRuleDiagnostic[] {
  const diagnostics: CatalogRuleDiagnostic[] = [];
  const byId = buildEntryIndex(entries, (entry) => entry.id);
  const validRecords = entries.filter((entry) => entry.schemaValid).map((entry) => ({
    entry, record: entry.document as unknown as ChangeRecord,
  }));
  const renameEdges = validHistoryEdges(entries);
  // Only a read-only change query may see a rename/delete between file operations.
  // Strict catalog validation and write projections require the actual targets.
  const deletions = validHistoryDeletions(entries, bundle, discovery);
  const moving = discovery ? validHistoryEdges(entries, "applying") : [];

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
        if (targetIds[type].has(currentId)) return true;
        if (discovery && isMaintenanceRecord(record) && record.operation === "update" && record.status === "applying") {
          return targetIds[type].has(String(record.apply.before.id));
        }
        return moving.length > 0 && record.status !== "pending" && record.status !== "applying" &&
          targetIds[type].has(resolveDocumentId(moving, type, currentId, record.apply?.at ?? referencedAt, recordId));
      },
      validateSnapshot: (type, document) => documentSnapshotErrors(type, bundle, document),
    });
    diagnostics.push(...errors.map((error) => ({ ...error, kind: "change" as const, source: entry.source })));
  }
  return diagnostics;
}
