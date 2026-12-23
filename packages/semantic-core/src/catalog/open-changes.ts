import { createHash } from "node:crypto";
import { importMembers, isAssetImport } from "../changes/asset-import.ts";
import { isMaintenanceRecord } from "../changes/document-maintenance.ts";
import { isLineageAttachment } from "../changes/lineage-attachment.ts";
import type { ChangeDocumentRef, ChangeDocumentType, ChangeRecord } from "../changes/types.ts";

export interface OpenChangeQuery {
  status?: "pending" | "applying" | "open";
  kind?: ChangeDocumentType;
  documentId?: string;
  limit?: number;
  cursor?: string;
}

/** Participants, not references. Approval may have removed some proposed members. */
export function changeTargets(record: ChangeRecord): ChangeDocumentRef[] {
  if (isAssetImport(record)) {
    const targets = record.apply?.import_targets ??
      importMembers(record.proposal, record.import_fields, record.import_metrics).map(({ target }) => target);
    return targets.map(({ type, id }) => ({ type, id }));
  }
  if (isLineageAttachment(record)) {
    return [record.document, ...record.lineage_attachment.members.map(({ id }) => ({ type: "asset" as const, id }))];
  }
  if (isMaintenanceRecord(record) && record.operation === "update") {
    return [record.document, { type: record.document.type, id: String(record.apply.before.id) }];
  }
  return [record.document];
}

export function openChangePage(records: ChangeRecord[], query: OpenChangeQuery, limit: number) {
  const { status = "pending", kind, documentId, cursor } = query;
  const rows = records.flatMap(record => {
    if (status !== "open" && record.status !== status) return [];
    const matched_documents = changeTargets(record).filter(({ type, id }) =>
      (kind === undefined || kind === type) && (documentId === undefined || documentId === id));
    return matched_documents.length ? [{ record, matched_documents }] : [];
  });
  return changePage(rows, [status, kind, documentId], limit, cursor);
}

/** Bind an offset to a filtered view. A single page without a cursor needs no digest. */
export function pageCursor<T>(rows: T[], scope: unknown, cursor: string | undefined, revision: (row: T) => unknown) {
  const total = rows.length;
  const offset = typeof cursor === "string" ? Number(cursor.split(".", 1)[0]) : 0;
  let digest: ReturnType<typeof createHash> | undefined;
  function token(index: number) {
    if (!digest) {
      digest = createHash("sha256").update(JSON.stringify(scope));
      for (const row of rows) digest.update(JSON.stringify(revision(row)));
    }
    return index + "." + digest.copy().update(String(index)).digest("base64url");
  }
  if (cursor !== undefined && (!Number.isSafeInteger(offset) || offset <= 0 || offset >= total || cursor !== token(offset))) {
    throw new RangeError("Invalid or stale cursor. Restart from the first page without cursor.");
  }
  return { offset, token };
}

export function changePage<T extends { record: ChangeRecord }>(
  rows: T[], scope: (string | undefined)[], limit: number, cursor?: string,
) {
  rows.sort(({ record: left }, { record: right }) => Date.parse(right.created_at) - Date.parse(left.created_at) ||
    (left.id < right.id ? -1 : Number(left.id > right.id)));

  const total = rows.length;
  const { offset, token } = pageCursor(rows, scope, cursor, row => row.record);
  const changes = rows.slice(offset, offset + limit).map(({ record, ...summary }) => {
    const { id, document, operation, status, created_at, rationale, workflow, dsh_session_id } = record;
    return { id, document, operation, status, created_at, ...summary,
      ...(rationale ? { rationale: rationale.slice(0, 240) } : {}),
      ...(workflow ? { workflow } : {}), ...(dsh_session_id ? { dsh_session_id } : {}) };
  });
  const truncated = offset + changes.length < total;
  return { changes, total, truncated, next_cursor: truncated ? token(offset + changes.length) : null };
}
