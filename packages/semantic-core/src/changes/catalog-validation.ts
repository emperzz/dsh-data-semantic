
import type { CatalogEntry } from "../catalog/scan.ts";
import type { CatalogRuleDiagnostic } from "../catalog/types.ts";
import { buildEntryIndex, findDuplicateEntry } from "../fs/entry-index.ts";
import type { SchemaBundle } from "../validation/types.ts";
import { checkChange } from "./checks.ts";
import { documentSnapshotErrors, isValidDeletionRecord } from "./deletion.ts";
import { collectRenameEdges, findHistoryDeletion, resolveDocumentId } from "./rename-chain.ts";
import type { ChangeDocumentType, ChangeRecord } from "./types.ts";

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
  // Historic applied updates can carry an id-only before snapshot.
  const renameEdges = collectRenameEdges(validRecords.map(({ record }) => record));
  const deletions = validRecords.flatMap(({ entry, record }) =>
    record.operation === "delete" && record.status === "applied" &&
    isValidDeletionRecord(record, entry.fileName, bundle) ? [record] : [],
  ).sort((left, right) =>
    Date.parse(left.created_at) - Date.parse(right.created_at) || left.id.localeCompare(right.id));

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
      validateAfter: (type, document, allowHistorical) =>
        documentSnapshotErrors(type, bundle, document, { allowHistorical }),
    });
    diagnostics.push(...errors.map((error) => ({ ...error, kind: "change" as const, source: entry.source })));
  }
  return diagnostics;
}
